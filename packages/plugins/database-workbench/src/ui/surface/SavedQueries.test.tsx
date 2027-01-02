// @vitest-environment jsdom
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { bigQueryEngine } from '../../../../database-bigquery/src/connection.js';
import { clickHouseEngine } from '../../../../database-clickhouse/src/connection.js';
import { duckDbEngine } from '../../../../database-duckdb/src/connection.js';
import { seedDuckDbFixture } from '../../../../database-duckdb/test-support/nativeFixture.js';
import { act, cloneElement, isValidElement, Profiler, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeferred } from '../../../../../../apps/cli/src/testkit/async/deferred.js';
import { DATABASE_CONNECTION_RESOURCE_ID_V1 } from '@happier-dev/database-protocol';
import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import { ANALYTICS_VIEW_DETAIL_SURFACE_V1, DATABASE_TARGETS_LIST_ACTION_ID_V1, encodeAnalyticsViewArtifact, openAnalyticsViewArtifact, SAVED_DATABASE_QUERY_COLLECTION_ID_V1, SAVED_DATABASE_QUERY_EXECUTABLE_SUPERSEDED_FIELD_V1, SAVED_DATABASE_QUERY_READ_ACTION_V1, SavedDatabaseQueryReadResultV1Schema } from '@happier-dev/database-protocol/v1';
import {
  computeSha256HexDigest,
  PluginError,
  type JsonValue,
  type DatabaseEnginesServiceV1,
  type PluginDatabaseEngineDefinitionV1,
} from '@happier-dev/plugin-sdk';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1, DatabaseCapabilityV1Schema, type DatabaseDescriptorV1 } from '@happier-dev/plugin-sdk/database';
import { databaseActionLocalIdV1, type ActionsService } from '@happier-dev/plugin-sdk/actions';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import {
  createPluginTestkit,
  createPluginUiActionControlTestHost,
  createPluginUiTestkit,
  createSurfaceContextFixture,
  createTestResourceInvocationContext,
  type PluginUiTestkitExecuteActionInput,
  type PluginUiTestkitHostHandlers,
} from '@happier-dev/plugin-sdk/testing';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import * as transport from '@happier-dev/plugin-sdk/protocol';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import { defineUiSurface, formatHappierAsOfTime, usePluginTheme } from '@happier-dev/plugin-ui';
import { renderDeclarativeView } from '@happier-dev/plugin-ui/declarative';
import type { PluginUiDataClient } from '@happier-dev/plugin-ui/data';
import { usePluginUiSurfaceBridge } from '@happier-dev/plugin-ui/advanced';
import { HappierPageChromeProvider } from '@happier-dev/plugin-ui/presentation';
import type { HostPeopleDirectory, HostPeopleDirectoryRequest } from '@happier-dev/plugin-ui/hostApi';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { completePresentationPluginUiDataClient } from '../../../../../../apps/ui/sources/dev/testkit/pluginUiDataClient';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { TEAM_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/teams/actionIdsV1';
import {
  ANALYTICS_VIEW_ACTION_IDS, ANALYTICS_VIEWS_PLUGIN_ID, ArtifactActionInputSchemasV1, ArtifactActionOutputSchemasV1,
  type PluginDynamicResourceInvocationOptionsV1, type PluginDynamicResourceRuntime, type PluginResourceContextV1, type ResourcesService,
} from '@happier-dev/plugin-sdk/resources';
import { PluginDynamicResourceContributionV2Schema } from '@happier-dev/protocol/plugins/contributions/v2';
import { NO_TEAM_CAPABILITIES_V1 } from '@happier-dev/protocol/teams/capabilities';
import { TeamsListInputV1Schema, TeamsPageV1Schema } from '@happier-dev/protocol/teams/projections';
import {
  ANALYTICS_VIEW_DETAIL_ID, ANALYTICS_VIEW_DETAIL_RESOURCE_ID, ANALYTICS_VIEW_DOCUMENT_ID,
} from '../../../../analytics-views/src/actionIds.js';
import { renderSurface as renderSavedView } from '../../../../analytics-views/src/SavedViewSurface.js';
import { plugin as analyticsViews } from '../../../../analytics-views/src/manifest.js';
import {
  createWorkbenchAccountCollectionFixture,
  resolveWorkbenchAccountCollectionFixture,
} from '../../accountCollections.testkit.js';
import { createMemoryDaemonStorageFixture } from '../../daemonStorage.testkit.js';
import { PLUGIN_MANIFEST as bigQueryManifest } from '../../../../database-bigquery/src/manifest.js';
import { describeDatabaseConnection } from '../../connection.js';
import databaseEnglish from '../../i18n/en.json';
import { databaseConnections } from '../../databaseConnections.js';
import {
  SAVED_DATABASE_QUERY_DEPRECATE_ACTION_LOCAL_ID_V1,
  SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1,
  SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1,
  SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1,
  SAVED_DATABASE_QUERY_SHARE_ACTION_LOCAL_ID_V1,
  SAVED_DATABASE_QUERY_VERIFY_ACTION_LOCAL_ID_V1,
} from '../../actionIdsSavedQueries.js';
import { plugin } from '../../manifest.js';
import { savedDatabaseQueries } from '../../savedQueries.js';
import { useDatabaseSavedQuery, WorkbenchProvider } from '../hooks.js';
import type { WorkbenchInstance } from '../workbench.js';
import { DatabaseConsole } from './DatabaseConsole.js';
import * as savedQueryProjection from '../savedQueries.js';
import { databaseTargetKey, useWorkbenchMount } from './mount.js';
import { SavedQueriesRailGroup, useSavedQueryList, useSavedQueryMenu } from './SavedQueries.js';
import { CONSOLE_RESULT_PAGE_ROWS } from './pageSize.js';
import { decodeWorkbenchSubPath } from './subPath.js';
import { WORKBENCH_PAGE_VIEW_ID } from './views.js';
import { renderSurface as renderPage } from './WorkbenchPage.js';
import { WorkbenchRail } from './WorkbenchRail.js';
import { computerOwnerEngines } from '../../computerFiles.testkit.js';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const postgres = vi.hoisted(() => ({
  connect: vi.fn(),
  query: vi.fn<(sql: string) => { fields: { name: string; dataTypeID: number }[]; rows: string[][]; rowCount: number | null; command: string }>(),
}));

vi.mock('pg', async importOriginal => {
  const { EventEmitter } = await import('node:events');
  const pg = await importOriginal<typeof import('pg')>();
  if (process.env.HAPPIER_TEST_NATIVE_POSTGRES_URL) return pg;
  class Client extends EventEmitter {
    connection = new EventEmitter();
    // Use pg's callback result path, as with a configured driver timeout.
    connectionParameters = { query_timeout: 1 };
    async connect() {
      postgres.connect();
      this.connection.emit('parameterStatus', { parameterName: 'standard_conforming_strings', parameterValue: 'on' });
    }
    query(request: { text: string; callback: (error: Error | null, result?: ReturnType<typeof postgres.query>) => void }) {
      queueMicrotask(() => {
        try { request.callback(null, postgres.query(request.text)); }
        catch (error) { request.callback(error instanceof Error ? error : new Error(String(error))); }
      });
    }
    async end() {}
  }
  return { ...pg, Client };
});

const owner = 'owner-account';
const connectionRef = { ownerAccountId: owner, connectionId: 'billing' };
const chosenMachine = { machineId: 'machine', installationId: 'installation' };
const consoleMountId = 'saved-query-console';
const ownerCall = {
  requesterAccount: { accountId: owner },
  authority: 'present_user',
  agentCaller: false,
  chosenMachine,
} as const;

const catalogueTeam = { id: 'finance-team', name: 'Finance' };
const teamConnection = { ownerAccountId: 'team-peer', connectionId: 'team-billing' };

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function settle(rounds = 10) {
  for (let index = 0; index < rounds; index += 1)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

/** The daemon side is the real Workbench plugin over in-memory Account Collections and a real SQLite file. */
async function daemon(
  setup?: (database: ReturnType<typeof openSqliteDatabaseSync>) => void,
  holdSqliteConnection = false,
  connectionAddress?: string,
  definition?: PluginDatabaseEngineDefinitionV1,
  savedQueryPageSize?: number,
) {
  const contributedEngine = bigQueryManifest.contributes.databaseEngines?.find(engine =>
    connectionAddress?.startsWith(`${engine.id}://`));
  const databaseEngines: DatabaseEnginesServiceV1 = definition ? {
    ...computerOwnerEngines,
    list: () => [{ id: definition.declaration.engineId, ...definition.declaration }],
    async open(engine, input) {
      expect(engine).toBe(definition.declaration.engineId);
      const connection = await definition.runtime.open(input);
      return {
        engine,
        execute: (operation, signal) => definition.runtime.execute(connection, operation, signal),
        close: () => definition.runtime.close(connection),
      };
    },
  } : contributedEngine ? {
    ...computerOwnerEngines,
    list: () => [{ ...contributedEngine, capabilities: contributedEngine.capabilities.map(capability =>
      DatabaseCapabilityV1Schema.parse(capability)) }],
  } : computerOwnerEngines;
  const directory = await mkdtemp(join(tmpdir(), 'dbw-saved-query-ui-'));
  const path = join(directory, 'billing.sqlite');
  const database = openSqliteDatabaseSync(path);
  try { setup?.(database); }
  finally { database.close(); }
  const { collection: queryRows } = createWorkbenchAccountCollectionFixture({
    definition: savedDatabaseQueries,
    pluginId: plugin.manifest.id,
  });
  const { collection: connectionRows } =
    createWorkbenchAccountCollectionFixture({
      definition: databaseConnections,
      pluginId: plugin.manifest.id,
    });
  await connectionRows.put(
    {
      ...connectionRef,
      engine: definition?.declaration.engineId ?? contributedEngine?.id ?? (connectionAddress ? 'postgresql' : 'sqlite'),
      label: 'billing_dev',
      savedSecretRef: 'opaque-ref',
      placement: 'machine',
      agentAccess: 'read',
      projectKey: 'project',
      originScope: {
        kind: 'worktree',
        accountId: owner,
        projectKey: 'project',
        installationId: chosenMachine.installationId,
        workspace: {
          serverId: 'home',
          machineId: chosenMachine.machineId,
          workspaceId: 'workspace',
          rootPath: '/project',
        },
      },
    },
    { expectedRevision: 'absent' },
  );
  // Home owns grants; this records the view grant the owner's Share asked for.
  type SetGrant = Parameters<typeof queryRows.sharing.setGrant>[1];
  let grants: { rowId: string; grant: SetGrant }[] = [];
  let refuseGrant = false;
  const queries = {
    ...queryRows,
    ...(savedQueryPageSize === undefined ? {} : {
      query: (selection: Parameters<typeof queryRows.query>[0], options?: Parameters<typeof queryRows.query>[1]) =>
        queryRows.query({ limit: savedQueryPageSize, ...selection }, options),
    }),
    sharing: {
      ...queryRows.sharing,
      async setGrant(rowId: string, grant: SetGrant) {
        if (refuseGrant) {
          refuseGrant = false;
          throw new PluginError({ code: 'collection_unavailable' });
        }
        grants.push({ rowId, grant });
        return { changed: true };
      },
      async revokeTeamGrants(rowIds: readonly string[]) {
        const before = grants.length;
        grants = grants.filter(grant => !rowIds.includes(grant.rowId) || grant.grant.principal.kind === 'account');
        return { changed: grants.length !== before };
      },
      async listGrants(rowId: string) {
        return { ownerAccountId: owner, access: 'owner' as const,
          grants: grants.filter(grant => grant.rowId === rowId).map(({ grant }) => ({
            principal: grant.principal, accessLevel: grant.accessLevel, createdByAccountId: owner,
            createdAt: 0, display: { name: null },
          })),
        };
      },
    },
  };
  const account: PluginAccountStorageScope = {
    get kv(): never {
      throw new Error('Expected requester-bound Collections');
    },
    collection(declared) {
      if (Object.is(declared, savedDatabaseQueries))
        return resolveWorkbenchAccountCollectionFixture(
          declared,
          savedDatabaseQueries,
          queries,
        );
      if (Object.is(declared, databaseConnections))
        return resolveWorkbenchAccountCollectionFixture(
          declared,
          databaseConnections,
          connectionRows,
        );
      throw new Error('Unexpected collection');
    },
  };
  const unexpected = async (): Promise<never> => {
    throw new Error('Unexpected Saved Secret operation');
  };
  const storage = { ...createMemoryDaemonStorageFixture().storage, account };
  const secrets = {
    readSavedSecret: async () => connectionAddress ?? pathToFileURL(path).href,
    saveShared: unexpected,
    status: unexpected,
    get: unexpected,
    set: unexpected,
    delete: unexpected,
  };
  let connectionDemand: {
    producer: Awaited<ReturnType<NonNullable<PluginDynamicResourceRuntime['createProducer']>>>;
    context: ReturnType<typeof createTestResourceInvocationContext>;
    subscriptionId?: string;
  } | undefined;
  const resources: ResourcesService = {
    ...createTestResourceInvocationContext().resources,
    async invokeDemand(input, options) {
      const demand = connectionDemand;
      if (!demand?.producer.invoke || demand.context.signal.aborted
        || input.resourceId !== DATABASE_CONNECTION_RESOURCE_ID_V1 || input.subscriptionId !== demand.subscriptionId) {
        throw new PluginError({ code: 'plugin_resource_demand_unavailable' });
      }
      return demand.producer.invoke(input.input, { signal: options?.signal ?? demand.context.signal });
    },
  };
  const kit = await createPluginTestkit({
    manifest: plugin.manifest,
    module: plugin,
    services: { databaseEngines,
      logger: {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        diagnostic: vi.fn(),
      },
      storage,
      secrets,
      ...(holdSqliteConnection ? { resources } : {}),
    },
  });
  cleanups.push(async () => {
    try { await connectionDemand?.producer.dispose(); }
    finally { await kit.dispose().finally(() => rm(directory, { recursive: true, force: true })); }
  });
  async function readConnection() {
    const demand = connectionDemand;
    if (!demand || demand.context.signal.aborted) {
      throw new PluginError({ code: 'plugin_resource_demand_unavailable' });
    }
    const content = await demand.producer.read(demand.context);
    const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
    return { contentType: 'application/json', digest: `sha256:${computeSha256HexDigest(bytes)}`, bytes };
  }
  async function watchConnection(launchInput: JsonValue | undefined, signal: AbortSignal) {
    if (connectionDemand && !connectionDemand.context.signal.aborted) {
      throw new Error('The Console fixture expects one active connection watch');
    }
    await connectionDemand?.producer.dispose();
    connectionDemand = undefined;
    signal.throwIfAborted();
    const resource = kit.registration('resources', DATABASE_CONNECTION_RESOURCE_ID_V1);
    if (!resource?.createProducer) throw new Error('Expected the Workbench connection producer');
    const context = createTestResourceInvocationContext({ databaseEngines,
      ...ownerCall, signal, secrets, accountStorage: account, daemonStorage: storage.daemon, resources,
      context: { kind: 'surface', mountInstanceKey: consoleMountId, launchInput: launchInput ?? null },
    });
    connectionDemand = { producer: await resource.createProducer(context), context };
    return { digest: (await readConnection()).digest };
  }
  function bindConnectionSubscription(subscriptionId: string) {
    if (!connectionDemand || connectionDemand.context.signal.aborted) {
      throw new PluginError({ code: 'plugin_resource_demand_unavailable' });
    }
    connectionDemand.subscriptionId = subscriptionId;
  }
  const invoked: { action: string; input: unknown }[] = [];
  function sharedAccountStorage(access: 'view' | 'edit'): PluginAccountStorageScope {
    const unavailable = () => new PluginError({ code: 'collection_unavailable' });
    const readSharedQuery: typeof queries.sharing.get = async ({ ownerAccountId, rowId }) => {
      const row = ownerAccountId === owner ? await queryRows.get(rowId) : null;
      if (!row) throw unavailable();
      return { ...row, ownerAccountId, access };
    };
    return {
      get kv(): never { throw new Error('Expected requester-bound Collections'); },
      collection(declared) {
        if (Object.is(declared, savedDatabaseQueries)) {
          return resolveWorkbenchAccountCollectionFixture(declared, savedDatabaseQueries, {
            ...queries,
            sharing: {
              ...queries.sharing,
              get: readSharedQuery,
              async put({ ownerAccountId, value, expectedRevision }, options) {
                if (access !== 'edit' || ownerAccountId !== owner) throw unavailable();
                await queryRows.put(value, { expectedRevision, signal: options?.signal });
                return readSharedQuery({ ownerAccountId, rowId: value.rowId });
              },
            },
          });
        }
        if (Object.is(declared, databaseConnections)) {
          return resolveWorkbenchAccountCollectionFixture(declared, databaseConnections, {
            ...connectionRows,
            sharing: {
              ...connectionRows.sharing,
              async get({ ownerAccountId, rowId }) {
                const row = ownerAccountId === owner ? await connectionRows.get(rowId) : null;
                if (!row) throw unavailable();
                return { ...row, ownerAccountId, access };
              },
            },
          });
        }
        throw new Error('Unexpected collection');
      },
    };
  }
  /** The test transport binds the signed-in requester to their own Home Collection grants. */
  async function invoke(action: string, input: unknown, shared?: { accountId: string; access: 'view' | 'edit' }): Promise<JsonValue> {
    invoked.push({ action, input });
    const requester = shared === undefined ? ownerCall : {
      ...ownerCall,
      requesterAccount: { accountId: shared.accountId },
      services: { storage: { ...storage, account: sharedAccountStorage(shared.access) } },
    };
    return projectNativeJsonValueForTransport(
      await kit.invokeAction(action, input as JsonValue, requester),
    ) as JsonValue;
  }
  return { path, invoke, invoked, get grants() { return grants; }, failNextGrant: () => { refuseGrant = true; }, queryRows, readConnection, watchConnection, bindConnectionSubscription };
}

function connectionDescriptor(): DatabaseDescriptorV1 {
  const base = createDatabaseDescriptorV1Fixture();
  return {
    ...base,
    target: { kind: 'connection', ...connectionRef },
    label: 'billing_dev',
    engine: 'sqlite',
    access: { canRead: true, canWrite: false },
  };
}

/** What the Console puts in its header, as the phone bar receives it: the surface's own contexts, nothing of the page's. */
const headerBarMenu: { current: ReactNode } = { current: null };
function HeaderBarProbe(props: Readonly<{ targetKey: string }>) {
  const bridge = usePluginUiSurfaceBridge();
  const savedQuery = useDatabaseSavedQuery(props.targetKey);
  const menu = useSavedQueryMenu({ targetKey: props.targetKey, savedQuery, onShare() {}, onEditDefaults() {} });
  // The origin hook returns its header element directly; the candidate publishes it in the menu result.
  headerBarMenu.current = bridge(isValidElement(menu) ? menu : menu?.header ?? null);
  return null;
}

async function mountConsole(options: Parameters<typeof mountWorkbench>[0]) {
  const { instance, ...mount } = await mountWorkbench(options);
  if (!instance) throw new Error('The workbench mount must be live');
  return { ...mount, instance };
}

async function mountWorkbench(
  options: Readonly<{
    sql: string;
    headerBar?: boolean;
    /** Mount under a phone's page chrome, which takes the header's actions into its navigation bar. */
    phone?: boolean;
    onFoldedLayout?: (setFolded: (folded: boolean) => void) => void;
    onHeaderCommit?: () => void;
    teams?: readonly { id: string; name: string }[];
    sharingReads?: string[];
    readTeamPage?: (request: PluginUiTestkitExecuteActionInput, page: JsonValue) => Promise<JsonValue>;
    showRail?: boolean;
    readRailPage?: (input: { cursor?: string; connectionRef?: typeof connectionRef }) => Promise<JsonValue>;
    setupDatabase?: Parameters<typeof daemon>[0];
    savedQueryPageSize?: number;
    seedSavedQueries?: (remote: Awaited<ReturnType<typeof daemon>>) => Promise<void>;
    remote?: Awaited<ReturnType<typeof daemon>>;
    destinationSubPath?: string;
    describeSavedConnection?: (input: PluginUiTestkitExecuteActionInput['input']) => DatabaseDescriptorV1;
    descriptor?: DatabaseDescriptorV1;
    holdSqliteConnection?: true;
    peopleDirectory?: (request: HostPeopleDirectoryRequest) => HostPeopleDirectory | null;
    createAnalyticsView?: (input: PluginUiTestkitExecuteActionInput['input']) => JsonValue;
    openSurface?: PluginUiTestkitHostHandlers['openSurface'];
    onSavedQueryOpened?: () => void;
    invokeAnalyticsView?: (localId: string, input: JsonValue | undefined, remote: Awaited<ReturnType<typeof daemon>>) => Promise<JsonValue>;
  }>,
) {
  const { holdSqliteConnection } = options;
  const remote = options.remote ?? await daemon(options.setupDatabase, holdSqliteConnection, undefined, undefined, options.savedQueryPageSize);
  await options.seedSavedQueries?.(remote);
  const descriptor = options.descriptor ?? connectionDescriptor();
  const snapshot = JSON.stringify({
    descriptor,
    ownWriteRevision: 0,
    relationRevisions: [],
  });
  const digest = `sha256:${computeSha256HexDigest(snapshot)}`;
  const targetKey = databaseTargetKey(descriptor);
  const scope = { kind: 'catalog' as const };
  let mounted: WorkbenchInstance | null = null;
  const control = createPluginUiActionControlTestHost(
    async ({ action, input }) => {
      if (typeof action === 'object' && action.pluginId === ANALYTICS_VIEWS_PLUGIN_ID
        && action.localId === ANALYTICS_VIEW_ACTION_IDS.create && options.createAnalyticsView) {
        return { ok: true as const, result: options.createAnalyticsView(input) };
      }
      try {
        return {
          ok: true as const,
          result: typeof action === 'object' && action.pluginId === ANALYTICS_VIEWS_PLUGIN_ID && options.invokeAnalyticsView
            ? await options.invokeAnalyticsView(action.localId, input, remote)
            : await remote.invoke(typeof action === 'string' ? action : action.localId, input),
        };
      } catch (error) {
        if (error instanceof PluginError)
          return {
            ok: false as const,
            errorCode: error.code,
            error: error.message,
            // The real host names where the Action failed, and the Console shows such a refusal through another branch.
            failureCause: projectActionFailureCauseV1(error, 'action.handler'),
          };
        throw error;
      }
    },
  );
  const dataClient = completePresentationPluginUiDataClient({
    collection(declared) {
      return resolveWorkbenchAccountCollectionFixture(declared, savedDatabaseQueries, {
        ...remote.queryRows,
        sharing: {
          ...remote.queryRows.sharing,
          async sharedWithMe(...args) {
            options.sharingReads?.push('sharedWithMe');
            return remote.queryRows.sharing.sharedWithMe(...args);
          },
          async listGrants(rowId) {
            options.sharingReads?.push('listGrants');
            return {
              pluginId: plugin.manifest.id, collectionId: savedDatabaseQueries.id,
              ownerAccountId: owner, rowId, access: 'owner',
              grants: remote.grants.filter(grant => grant.rowId === rowId).map(({ grant: { principal, accessLevel } }) => ({
                principal, accessLevel,
                createdByAccountId: owner, createdAt: 0,
                display: { name: principal.kind === 'team'
                  ? options.teams?.find(team => team.id === principal.teamId)?.name ?? null : null },
              })),
            };
          },
        },
      });
    },
    async openCollectionQuery() { throw new Error('Unexpected collection query'); },
  });
  function MountedConsole(context: RenderContext) {
    const [foldedLayout, setFoldedLayout] = useState(false);
    const onFoldedLayout = options.onFoldedLayout;
    useEffect(() => { onFoldedLayout?.(setFoldedLayout); }, [onFoldedLayout]);
    const sdkHostApi = context.hostApi;
    const hostApi = useMemo((): RenderContext['hostApi'] => {
      if (!holdSqliteConnection) return sdkHostApi;
      return {
        ...sdkHostApi,
        async watchResource(...args) {
          const watch = await sdkHostApi.watchResource(...args);
          // The SDK fixture's handler receives the watch lifetime; its acknowledgement carries the ID.
          if (args[0] === DATABASE_CONNECTION_RESOURCE_ID_V1) {
            remote.bindConnectionSubscription(watch.subscriptionId);
          }
          return watch;
        },
      };
    }, [holdSqliteConnection, remote, sdkHostApi]);
    mounted = useWorkbenchMount(
      { ...context, hostApi },
      { scope, descriptor } as never,
      {
        targetKey,
        mode: 'console',
        sort: [],
        columns: [],
        page: { rows: 50, offset: 0 },
        fkTrail: [],
      },
      { pageLocation: false },
    );
    const console = (
      mounted && (
        <WorkbenchProvider instance={mounted}>
          {options.readRailPage ? <WorkbenchRail targetKey={targetKey} /> : options.showRail
            ? <SavedQueriesRailGroup targetKey={targetKey} selected={false} onOpened={options.onSavedQueryOpened ?? (() => {})} />
            : null}
          {options.readRailPage || options.onSavedQueryOpened ? null : options.showRail
            ? <div data-testid="saved-query-console"><DatabaseConsole targetKey={targetKey} /></div>
            : <DatabaseConsole targetKey={targetKey} />}
          {options.headerBar ? <Profiler id="saved-query-header" onRender={options.onHeaderCommit ?? (() => {})}>
            <HeaderBarProbe targetKey={targetKey} />
          </Profiler> : null}
        </WorkbenchProvider>
      )
    );
    return onFoldedLayout
      ? <HappierPageChromeProvider chrome={foldedLayout ? phoneChrome : wideChrome}>{console}</HappierPageChromeProvider>
      : console;
  }
  let consoleReads = 0;
  let consoleText: JsonValue = { sql: options.sql, history: [] };
  const wideChrome = { showsTitle: false };
  const phoneChrome = { showsTitle: true, publishTitle: () => {},
    renderNavigationActions: (actions: ReactNode) => <div data-testid="phone-navigation-actions">{actions}</div> };
  const page = await createPluginUiTestkit({
    identity: {
      instanceId: consoleMountId,
      mountNonce: consoleMountId,
    },
    authorPlugin: { id: 'happier.database', version: '0.0.0' },
    surface: (context: RenderContext) => {
      const entry = options.destinationSubPath ? renderPage(context) : defineUiSurface((mountedContext: RenderContext) => options.phone
        ? <HappierPageChromeProvider chrome={phoneChrome}><MountedConsole {...mountedContext} /></HappierPageChromeProvider>
        : <MountedConsole {...mountedContext} />)(context);
      if (!isValidElement<{ dataClient?: PluginUiDataClient }>(entry)) throw new Error('Expected the mounted surface provider');
      return cloneElement(entry, { dataClient });
    },
    subPath: options.destinationSubPath,
    surfaceContext: createSurfaceContextFixture({
      mount: {
        kind: 'destination',
        destination: {
          pluginId: 'happier.database',
          localId: 'database-workbench',
        },
        container: 'appPage',
      },
      target: { kind: 'app' },
      ...(options.peopleDirectory ? { accountScope: { serverId: 'home', accountId: owner } } : {}),
    }),
    adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true, peopleDirectory: options.peopleDirectory }),
    handlers: {
      readResource: async ({ resource }) => {
        if (holdSqliteConnection && resource === DATABASE_CONNECTION_RESOURCE_ID_V1) {
          return remote.readConnection();
        }
        return { contentType: 'application/json', digest, bytes: new TextEncoder().encode(snapshot) };
      },
      watchResource: async ({ resource, input, signal }) => holdSqliteConnection && resource === DATABASE_CONNECTION_RESOURCE_ID_V1
        ? remote.watchConnection(input, signal) : { digest },
      deviceState: (request) => {
        if (!request.key?.includes('database-console'))
          return { status: 'ready', value: null };
        if (request.operation === 'read') consoleReads++;
        if (request.operation === 'write') consoleText = request.value;
        return {
          status: 'ready',
          value: request.operation === 'read' ? consoleText : null,
        };
      },
      notify: () => {},
      ...(options.openSurface ? { openSurface: options.openSurface } : {}),
      setUnsavedChanges: async () => {},
      readMachineDisplayName: async () => ({
        status: 'ready',
        displayName: 'MacBook Pro',
      }),
      actionControl: control.handler,
      executeAction: async (request: PluginUiTestkitExecuteActionInput) => {
        if (typeof request.action === 'object' && request.action.pluginId === ANALYTICS_VIEWS_PLUGIN_ID && options.invokeAnalyticsView) {
          return options.invokeAnalyticsView(request.action.localId, request.input, remote);
        }
        if (request.action === databaseActionLocalIdV1(DATABASE_TARGETS_LIST_ACTION_ID_V1) && options.describeSavedConnection) {
          return projectNativeJsonValueForTransport({ targets: [options.describeSavedConnection(request.input)], completeness: { complete: true } });
        }
        if (request.action === SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1 && options.readRailPage) {
          return options.readRailPage(request.input as { cursor?: string; connectionRef?: typeof connectionRef });
        }
        // The core Team directory is Home's; the workbench only reads names and ids from it.
        if (request.action === TEAM_LIST_ACTION_ID_V1) {
          const page = TeamsPageV1Schema.parse({ items: (options.teams ?? []).map(team => ({ ...team, description: null, logo: null,
            archivedAt: null, recovery: null, viewerRole: 'member', counts: null,
            policy: { v: 1, sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed',
              defaultSessionHistoryAccess: 'from_membership', admissionMode: 'invite_only', authenticationPolicy: null,
              authenticationPolicyStatus: 'available' },
            capabilities: { ...NO_TEAM_CAPABILITIES_V1, viewTeam: true },
            admission: { historyChoice: { admin: 'choice', member: 'choice', guest: 'hidden' } } })), nextCursor: null });
          return options.readTeamPage ? options.readTeamPage(request, page) : page;
        }
        return remote.invoke(typeof request.action === 'string' ? request.action : request.action.localId, request.input);
      },
    },
  });
  cleanups.push(() => page.dispose());
  await settle();
  return { consoleReads: () => consoleReads, page, control, remote, targetKey,
    get instance(): WorkbenchInstance | null { return mounted; } };
}

function typeInto(label: string, value: string, exclude?: ReadonlySet<Element>) {
  const input = [...document.querySelectorAll('input, textarea')].find(
    (node) => node.getAttribute('aria-label') === label && !exclude?.has(node),
  ) as HTMLInputElement | undefined;
  if (!input) throw new Error(`No field named ${label}`);
  const setter = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(input),
    'value',
  )!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('saved queries in the Console', () => {
  it('names the editor who verified the query for its owner and omits the verifier for a view-only reader', async () => {
    const sql = 'SELECT 42 AS revenue';
    const editor = { accountId: 'editor-account', access: 'edit' } as const;
    const viewer = { accountId: 'viewer-account', access: 'view' } as const;
    const { remote, page, instance, targetKey } = await mountConsole({ sql,
      peopleDirectory: ({ scope, enabled }) => enabled && scope.serverId === 'home' && scope.accountId === owner
        ? { status: 'ready', people: [
          { accountId: owner, name: 'Your account', nameIsFallback: true },
          { accountId: editor.accountId, name: 'Ada Navarro' },
        ], retry() {} }
        : null,
    });

    async function save(label: string) {
      const { ownerAccountId, rowId, revision } = SavedDatabaseQueryReadResultV1Schema.parse(
        await remote.invoke(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, { label, connectionRef, sql, parameters: [] }),
      );
      return { ownerAccountId, rowId, revision };
    }
    async function openAsOwner(ref: Awaited<ReturnType<typeof save>>) {
      const read = SavedDatabaseQueryReadResultV1Schema.parse(await remote.invoke(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, ref));
      const { sql } = read;
      if (sql === undefined) throw new Error('The saved query must have SQL for its owner');
      await act(async () => { await instance.console(targetKey).openSaved({ ...read, sql }); });
      await settle();
      return read;
    }

    const ref = await save('Revenue');
    await expect(remote.invoke(SAVED_DATABASE_QUERY_VERIFY_ACTION_LOCAL_ID_V1, ref, editor))
      .resolves.toMatchObject({ status: 'verified', access: 'edit' });
    const read = await openAsOwner(ref);

    const viewed = await remote.invoke(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, ref, viewer);
    expect(viewed).toMatchObject({ status: 'verified', access: 'view' });
    expect(viewed).not.toHaveProperty('verifiedByAccountId');
    expect(await page.getByText('Verified by Ada Navarro · revision 1')).toBeTruthy();
    expect(read).toHaveProperty('verifiedByAccountId', editor.accountId);
    await expect(remote.invoke(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, ref, editor))
      .resolves.toMatchObject({ verifiedByAccountId: editor.accountId });

    const ownerVerified = await save('Expenses');
    await remote.invoke(SAVED_DATABASE_QUERY_VERIFY_ACTION_LOCAL_ID_V1, ownerVerified);
    expect(await openAsOwner(ownerVerified)).toHaveProperty('verifiedByAccountId', owner);
    expect(await page.getByText('Verified · revision 1')).toBeTruthy();
  });

  it.each(['Run', 'Next page'] as const)('refreshes both saved revision badges when %s returns a withdrawal', async (action) => {
    const sql = 'SELECT i FROM items ORDER BY i';
    const { remote, page, control, instance, targetKey } = await mountConsole({
      sql: '', showRail: true, holdSqliteConnection: true, savedQueryPageSize: 1,
      setupDatabase(database) {
        database.exec(`CREATE TABLE items (i INTEGER NOT NULL);
          WITH RECURSIVE numbers(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM numbers WHERE i < ${CONSOLE_RESULT_PAGE_ROWS + 1})
          INSERT INTO items SELECT i FROM numbers;`);
      },
      async seedSavedQueries(remote) {
        const { ownerAccountId, rowId, revision } = SavedDatabaseQueryReadResultV1Schema.parse(
          await remote.invoke(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, { label: 'Revenue', connectionRef, sql, parameters: [] }),
        );
        await remote.invoke(SAVED_DATABASE_QUERY_VERIFY_ACTION_LOCAL_ID_V1, { ownerAccountId, rowId, revision });
        await remote.invoke(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, { label: 'Expenses', connectionRef, sql, parameters: [] });
      },
    });

    await page.press(await page.getByRole('button', { name: 'More saved queries' }));
    await settle();
    await page.press(await page.getByRole('button', { name: 'RevenueVerified · revision 1' }));
    await settle();
    const console = instance.console(targetKey);
    const { ownerAccountId, rowId, revision } = console.saved.get('saved')!;
    const ref = { ownerAccountId, rowId, revision };
    const exactReads = () => remote.invoked.filter(call => call.action === SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1).length;
    const listReads = () => remote.invoked.filter(call => call.action === SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1).length;
    const openingReads = exactReads();
    const loadedPages = listReads();
    expect(loadedPages).toBe(2);

    await act(async () => control.press('Run'));
    await settle();
    expect(console.execution.get('run').result).toMatchObject({ ok: true, provenance: { savedQuery: ref, status: 'verified' } });
    expect(listReads()).toBe(loadedPages);

    const other = await mountConsole({ sql: '', showRail: true, remote });
    try {
      await other.page.press(await other.page.getByRole('button', { name: 'More saved queries' }));
      await settle();
      await other.page.press(await other.page.getByRole('button', { name: 'RevenueVerified · revision 1' }));
      await settle();
      await other.page.press(await other.page.getByRole('button', { name: 'More' }));
      await act(async () => other.control.press('Deprecate revision 1'));
      await settle();
      expect(other.instance.console(other.targetKey).saved.get('saved')?.status).toBe('deprecated');
    } finally {
      await other.page.dispose();
    }
    const beforeWithdrawal = listReads();
    expect(await page.getByRole('button', { name: 'RevenueVerified · revision 1' })).toBeTruthy();

    await act(async () => control.press(action));
    await settle();

    const expectedRow = action === 'Run' ? 1 : CONSOLE_RESULT_PAGE_ROWS + 1;
    expect(console.execution.get('run').result).toMatchObject({
      ok: true, provenance: { savedQuery: ref, status: 'deprecated' },
      results: [{ rows: expect.arrayContaining([{ cells: [{ type: 'integer', value: String(expectedRow) }] }]) }],
    });
    const presented = document.querySelector('[data-testid="saved-query-console"]')!;
    expect.soft(presented.textContent).toContain('Deprecated · revision 1');
    expect.soft(presented.textContent).not.toContain('Verified · revision 1');
    expect.soft(console.saved.get('saved')).not.toHaveProperty('verifiedByAccountId');
    expect.soft(await page.queryByRole('button', { name: 'RevenueDeprecated · revision 1' })).toBeTruthy();
    expect(await page.getByRole('button', { name: 'ExpensesDraft · revision 1' })).toBeTruthy();
    expect(await page.queryByRole('button', { name: 'More saved queries' })).toBeUndefined();
    await page.press(await page.getByRole('button', { name: 'More' }));
    expect.soft(control.presentation('Deprecate revision 1')).toBeUndefined();
    expect(exactReads()).toBe(openingReads + 1);

    await act(async () => control.press(action === 'Run' ? 'Next page' : 'Run'));
    await settle();
    expect(listReads()).toBe(beforeWithdrawal);

    if (action === 'Run') {
      await act(async () => console.setEditorText('SELECT 42 AS i'));
      await settle();
      expect(await page.getByText('Edited, not saved')).toBeTruthy();
      await act(async () => control.press('Run'));
      await settle();
      expect(console.execution.get('run').result).toMatchObject({
        ok: true, results: [{ rows: [{ cells: [{ type: 'integer', value: '42' }] }] }],
      });
      expect(console.execution.get('run').result).not.toHaveProperty('provenance');
      expect(await page.getByText('Edited, not saved')).toBeTruthy();
    }
  });

  it.each(['another query', 'a local deprecation'] as const)('keeps %s after an older saved query Run answers', async (next) => {
    const sql = 'SELECT 42 AS i';
    const { remote, page, control, instance, targetKey } = await mountConsole({
      sql: '', showRail: true, holdSqliteConnection: true,
      async seedSavedQueries(remote) {
        for (const label of ['Revenue', 'Expenses']) {
          const { ownerAccountId, rowId, revision } = SavedDatabaseQueryReadResultV1Schema.parse(
            await remote.invoke(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, { label, connectionRef, sql, parameters: [] }),
          );
          if (label === 'Revenue') await remote.invoke(SAVED_DATABASE_QUERY_VERIFY_ACTION_LOCAL_ID_V1, { ownerAccountId, rowId, revision });
        }
      },
    });
    await page.press(await page.getByRole('button', { name: 'RevenueVerified · revision 1' }));
    await settle();

    const answered = createDeferred<void>();
    const deliver = createDeferred<void>();
    const runAction = databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1);
    const { invoke } = remote;
    vi.spyOn(remote, 'invoke').mockImplementation(async (action, input, shared) => {
      const result = await invoke(action, input, shared);
      if (action === runAction) {
        answered.resolve();
        await deliver.promise;
      }
      return result;
    });

    let run: Promise<void> | undefined;
    try {
      await act(async () => {
        run = control.press('Run');
        await answered.promise;
      });
      if (next === 'another query') {
        await page.press(await page.getByRole('button', { name: 'ExpensesDraft · revision 1' }));
      } else {
        await page.press(await page.getByRole('button', { name: 'More' }));
        await act(async () => control.press('Deprecate revision 1'));
      }
      await settle();
    } finally {
      await act(async () => {
        deliver.resolve();
        await run;
      });
    }

    const console = instance.console(targetKey);
    if (next === 'another query') {
      expect(console.saved.get('saved')).toMatchObject({ label: 'Expenses', status: 'draft' });
      expect(console.execution.get('run').result).toBeUndefined();
    } else {
      expect(console.saved.get('saved')).toMatchObject({ label: 'Revenue', status: 'deprecated' });
      expect(console.execution.get('run').result).toMatchObject({ ok: true, provenance: { status: 'verified' } });
    }
  });

  it('projects one saved-query badge per Console keystroke', async () => {
    const sql = 'SELECT 1';
    const { remote, instance, targetKey } = await mountConsole({ sql });
    const saved = SavedDatabaseQueryReadResultV1Schema.parse(await remote.invoke('queries/save', {
      label: 'Counted query', connectionRef, sql, parameters: [],
    }));
    const console = instance.console(targetKey);
    await act(async () => { await console.openSaved({ ...saved, sql }); });
    await act(async () => console.setEditorText('SELECT 2'));
    const badge = vi.spyOn(savedQueryProjection, 'savedQueryBadge');
    try {
      for (let value = 3; value < 23; value++) {
        await act(async () => console.setEditorText(`SELECT ${value}`));
      }
      expect(badge).toHaveBeenCalledTimes(20);
    } finally { badge.mockRestore(); }
  });

  it('saves and reopens BigQuery query revisions without a billed-byte ceiling', async () => {
    const sql = 'SELECT 42 AS value';
    const descriptor: DatabaseDescriptorV1 = { ...connectionDescriptor(), engine: 'bigquery',
      capabilities: [{ operation: 'statement.run', available: true, pricing: 'provider_bytes' }] };
    const { page, control, remote, instance, targetKey } = await mountConsole({ sql, descriptor });
    const revision = SavedDatabaseQueryReadResultV1Schema.parse(await remote.invoke('queries/save', {
      label: 'BigQuery query', connectionRef, sql, parameters: [],
    }));
    const console = instance.console(targetKey);
    await act(async () => { await console.openSaved({ ...revision, sql }); });
    await settle();
    expect(control.presentation('Estimate bytes')).toBeDefined();

    await act(async () => console.setText('SELECT 43 AS value'));
    await settle();
    await page.press(await page.getByRole('button', { name: 'Save query' }));
    await settle();
    await act(async () => control.press('Save query'));
    await settle();
    const saved = SavedDatabaseQueryReadResultV1Schema.parse(console.saved.get('saved'));
    expect(saved).toMatchObject({ queryId: revision.queryId, revision: revision.revision + 1 });
    const next = await remote.invoke('queries/read', {
      ownerAccountId: saved.ownerAccountId, rowId: saved.rowId, revision: saved.revision,
    });
    expect(next).toMatchObject({ queryId: revision.queryId, revision: 2, sql: 'SELECT 43 AS value', parameters: [] });
    expect(next).not.toHaveProperty('maximumBytesBilled');
  });

  it('preserves the Action-saved SQL and Verified revision when only the name changes', async () => {
    const sql = 'SELECT 1;';
    const read = SavedDatabaseQueryReadResultV1Schema;
    const { page, control, remote, instance, targetKey } = await mountConsole({
      sql: '', showRail: true, holdSqliteConnection: true,
      async seedSavedQueries(remote) {
        const { ownerAccountId, rowId, revision } = read.parse(await remote.invoke(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, {
          label: 'Report', connectionRef, sql, parameters: [],
        }));
        await remote.invoke(SAVED_DATABASE_QUERY_VERIFY_ACTION_LOCAL_ID_V1, { ownerAccountId, rowId, revision });
      },
    });
    const console = instance.console(targetKey);
    await page.press(await page.getByRole('button', { name: 'ReportVerified · revision 1' }));
    await settle();
    const { ownerAccountId, rowId, revision, queryId } = read.parse(console.saved.get('saved'));
    const ref = { ownerAccountId, rowId, revision };
    expect(console.text.get().sql).toBe(sql);

    await page.press(await page.getByRole('button', { name: 'More' }));
    await page.press(await page.getByRole('button', { name: 'Save query' }));
    await settle();
    await act(async () => typeInto('Name', 'Renamed report'));
    await act(async () => control.press('Save query'));
    await settle();

    expect.soft(console.saved.get('saved')).toMatchObject({ ...ref, label: 'Renamed report', status: 'verified', sql });
    expect.soft((await remote.queryRows.get(rowId))?.value[SAVED_DATABASE_QUERY_EXECUTABLE_SUPERSEDED_FIELD_V1]).toBeUndefined();
    expect(await remote.invoke(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, ref))
      .toMatchObject({ ...ref, label: 'Renamed report', status: 'verified', sql });

    await act(async () => console.setText('SELECT 2;'));
    await settle();
    await page.press(await page.getByRole('button', { name: 'Save query' }));
    await settle();
    await act(async () => control.press('Save query'));
    await settle();

    const saved = read.parse(console.saved.get('saved'));
    expect(await remote.invoke(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, {
      ownerAccountId: saved.ownerAccountId, rowId: saved.rowId, revision: saved.revision,
    })).toMatchObject({ queryId, revision: 2, label: 'Renamed report', status: 'draft', sql: 'SELECT 2' });
    expect((await remote.queryRows.get(rowId))?.value[SAVED_DATABASE_QUERY_EXECUTABLE_SUPERSEDED_FIELD_V1]).toBe(true);
  });

  it.each([
    { type: 'text', value: 'monthly', cleared: { defaultValue: { type: 'text', value: '' } } },
    { type: 'integer', value: '7', cleared: {} },
  ])('saves a cleared $type Console input after changing a different default in the save form', async ({ type, value, cleared }) => {
    const sql = 'SELECT ?1 AS period, ?2 AS region';
    const editedSql = 'SELECT ?1 AS reporting_period, ?2 AS region';
    const { page, control, remote, instance, targetKey } = await mountConsole({ sql, holdSqliteConnection: true });
    const read = SavedDatabaseQueryReadResultV1Schema;
    const original = read.parse(await remote.invoke(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, {
      label: 'Report range', connectionRef, sql, parameters: [
        { name: 'period', defaultValue: { type, value } },
        { name: 'region', defaultValue: { type: 'text', value: 'north' } },
      ],
    }));
    const console = instance.console(targetKey);
    await act(async () => { await console.openSaved({ ...original, sql }); });
    await act(async () => console.setEditorText(editedSql));
    await settle();
    await act(async () => typeInto('Value of ?1', ''));
    await page.press(await page.getByRole('button', { name: 'Save query' }));
    await settle();
    await act(async () => typeInto('Value of ?2', 'south'));
    await act(async () => control.press('Save query'));
    await settle();

    const { ownerAccountId, rowId, revision } = read.parse(console.saved.get('saved'));
    const saved = read.parse(await remote.invoke(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, { ownerAccountId, rowId, revision }));
    expect(saved).toMatchObject({ revision: 2, sql: editedSql });
    expect(saved.parameters).toEqual([
      { name: 'period', ...cleared },
      { name: 'region', defaultValue: { type: 'text', value: 'south' } },
    ]);
  });

  it('saves a default-only edit as a draft without changing the prior verified revision', async () => {
    const sql = 'SELECT ?1 AS period, ?2 AS region;';
    const { page, control, remote, instance, targetKey } = await mountConsole({ sql, holdSqliteConnection: true });
    const original = SavedDatabaseQueryReadResultV1Schema.parse(await remote.invoke('queries/save', {
      label: 'Parameterized answer', connectionRef, sql, parameters: [
        { name: '?1', defaultValue: { type: 'text', value: 'monthly' } },
        { name: '?2', defaultValue: { type: 'text', value: 'north' } },
      ],
    }));
    const verified = SavedDatabaseQueryReadResultV1Schema.parse(await remote.invoke('queries/verify', {
      ownerAccountId: original.ownerAccountId, rowId: original.rowId, revision: original.revision,
    }));
    await act(async () => { await instance.console(targetKey).openSaved({ ...verified, sql }); });
    await settle();
    await act(async () => typeInto('Value of ?1', 'quarterly'));
    await page.press(await page.getByRole('button', { name: 'More' }));
    await page.press(await page.getByRole('button', { name: 'Edit parameter defaults' }));
    await settle();
    await act(async () => typeInto('Value of ?2', 'south'));
    await act(async () => control.press('Save query'));
    await settle();

    expect(await page.getByText('Draft · revision 2')).toBeTruthy();
    const revision = instance.console(targetKey).saved.get('saved');
    expect(revision).toMatchObject({
      sql, parameters: [
        { name: '?1', defaultValue: { type: 'text', value: 'monthly' } },
        { name: '?2', defaultValue: { type: 'text', value: 'south' } },
      ],
    });
    if (!revision) throw new Error('Expected the saved revision');
    await act(async () => control.press('Run'));
    await settle();
    expect(instance.console(targetKey).execution.get('run').result).toMatchObject({
      ok: true, provenance: { savedQuery: { revision: 2 } },
      results: [{ rows: [{ cells: [{ type: 'text', value: 'quarterly' }, { type: 'text', value: 'south' }] }] }],
    });
    await act(async () => { await instance.console(targetKey).openSaved({ ...revision, sql }); });
    await settle();
    await act(async () => control.press('Run'));
    await settle();
    expect(instance.console(targetKey).execution.get('run').result).toMatchObject({
      ok: true, provenance: { savedQuery: { revision: 2 } },
      results: [{ rows: [{ cells: [{ type: 'text', value: 'monthly' }, { type: 'text', value: 'south' }] }] }],
    });
    expect(await remote.invoke('queries/read', { ownerAccountId: original.ownerAccountId, rowId: original.rowId, revision: original.revision })).toMatchObject({
      status: 'verified', parameters: original.parameters,
    });
  });

  it('opens the newer draft before editing the defaults of an offered Verified revision', async () => {
    const sql = 'SELECT ?1 AS period';
    const newerSql = 'SELECT ?1 AS newer_period';
    const readResult = SavedDatabaseQueryReadResultV1Schema;
    const ref = ({ ownerAccountId, rowId, revision }: ReturnType<typeof readResult.parse>) => ({ ownerAccountId, rowId, revision });
    const parameters = [{ name: 'period', defaultValue: { type: 'text', value: 'monthly' } }];
    let draft: ReturnType<typeof readResult.parse> | undefined;
    const { page, control, instance, targetKey } = await mountConsole({
      sql: '', showRail: true, holdSqliteConnection: true,
      async seedSavedQueries(remote) {
        const original = readResult.parse(await remote.invoke('queries/save', { label: 'Report range', connectionRef, sql, parameters }));
        await remote.invoke('queries/verify', ref(original));
        draft = readResult.parse(await remote.invoke('queries/save', {
          label: 'Report range', connectionRef, sql: newerSql, parameters, previous: ref(original),
        }));
      },
    });
    if (!draft) throw new Error('Expected the saved draft');
    const console = instance.console(targetKey);
    await page.press(await page.getByRole('button', { name: 'Report rangeVerified · revision 1' }));
    await settle();
    expect(console.text.get().sql).toBe(sql);
    await page.press(await page.getByRole('button', { name: 'More' }));
    await page.press(await page.getByRole('button', { name: 'Edit parameter defaults' }));
    await settle();
    expect(console.saved.get('saved')).toMatchObject({ ...ref(draft), status: 'draft' });
    expect(console.text.get().sql).toBe(newerSql);
    expect(await page.getByText('Save this query')).toBeTruthy();

    await act(async () => typeInto('Value of ?1', 'quarterly'));
    await act(async () => control.press('Save query'));
    await settle();
    expect(console.saved.get('saved')).toMatchObject({
      queryId: draft.queryId, revision: 3, status: 'draft', sql: newerSql,
      parameters: [{ name: 'period', defaultValue: { type: 'text', value: 'quarterly' } }],
    });
  });

  it.each(['rename', 'edit the defaults'])('opens the latest connection to %s from an older tab', async operation => {
    const sql = 'SELECT ?1 AS period';
    const newerSql = 'SELECT ?1 AS reporting_period';
    const newerConnection = { ...connectionRef, connectionId: 'reporting' };
    const descriptor = { ...connectionDescriptor(), target: { kind: 'connection' as const, ...newerConnection } };
    const parameters = [{ name: 'period', defaultValue: { type: 'text', value: 'monthly' } }];
    const opened: string[] = [];
    const { page, remote, instance, targetKey } = await mountConsole({
      sql,
      openSurface: ({ subPath }) => { if (subPath) opened.push(subPath); },
      describeSavedConnection(input) {
        expect(input).toMatchObject({ scope: descriptor.target });
        return descriptor;
      },
    });
    const read = SavedDatabaseQueryReadResultV1Schema;
    const ref = ({ ownerAccountId, rowId, revision }: ReturnType<typeof read.parse>) => ({ ownerAccountId, rowId, revision });
    const definition = { label: 'Report range', sql, parameters };
    const first = read.parse(await remote.invoke(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, { ...definition, connectionRef }));
    await act(async () => { await instance.console(targetKey).openSaved({ ...first, sql }); });
    const latest = read.parse(await remote.invoke(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, {
      ...definition, previous: ref(first), connectionRef: newerConnection, sql: newerSql,
    }));
    await settle();

    await page.press(await page.getByRole('button', { name: 'More' }));
    await page.press(await page.getByRole('button', { name: 'Edit parameter defaults' }));
    await settle();
    const destinationSubPath = opened.at(-1)?.replace(/^~run-on\/[^/]+\/[^/]+\/[^/]+\//u, '');
    expect(decodeWorkbenchSubPath(destinationSubPath)).toMatchObject({ target: descriptor.target, savedQuery: ref(latest) });
    const olderFields = new Set(document.querySelectorAll('input, textarea'));
    expect(instance.console(targetKey).saved.get('saved')).toMatchObject(ref(first));
    const editor = await mountWorkbench({ sql: '', remote, descriptor, destinationSubPath });
    expect(await editor.page.queryByText('Save this query')).toBeUndefined();
    await editor.page.press(await editor.page.getByRole('button', { name: 'More' }));
    await editor.page.press(await editor.page.getByRole('button', { name: 'Edit parameter defaults' }));
    await settle();
    expect(await editor.page.getByText('Save this query')).toBeTruthy();
    if (operation === 'rename') {
      await act(async () => typeInto('Name', 'Renamed report', olderFields));
    } else {
      await act(async () => typeInto('Value of ?1', 'quarterly', olderFields));
    }
    await act(async () => editor.control.press('Save query'));
    await settle();

    const expectedRevision = operation === 'rename' ? latest.revision : latest.revision + 1;
    const third = await remote.queryRows.get(`${latest.queryId}:3`);
    if (operation === 'rename') expect(third).toBeNull();
    const edited = operation === 'rename' ? await remote.queryRows.get(latest.rowId) : third;
    expect(edited?.value.body).toMatchObject({
      revision: expectedRevision, connectionRef: newerConnection, sql: newerSql, label: operation === 'rename' ? 'Renamed report' : latest.label,
      parameters: [{ name: 'period', defaultValue: { type: 'text', value: operation === 'rename' ? 'monthly' : 'quarterly' } }],
    });
  });

  it.each([
    ['positional', 'SELECT ? AS start_value, ? AS end_value'],
    ['named', 'SELECT @from AS start_value, @to AS end_value'],
  ])('renames a verified BigQuery query with %s parameters in place', async (_mode, sql) => {
    const { engine, capabilities } = describeDatabaseConnection('bigquery://fixture', {
      ...computerOwnerEngines,
      list: () => (bigQueryManifest.contributes.databaseEngines ?? []).map(declaration => ({
        ...declaration, capabilities: declaration.capabilities.map(capability => DatabaseCapabilityV1Schema.parse(capability)),
      })),
    });
    const descriptor = { ...connectionDescriptor(), engine, capabilities: [...capabilities] };
    const { page, control, remote, instance, targetKey } = await mountConsole({ sql, descriptor });
    const read = SavedDatabaseQueryReadResultV1Schema;
    const ref = ({ ownerAccountId, rowId, revision }: ReturnType<typeof read.parse>) => ({ ownerAccountId, rowId, revision });
    const parameters = ['from', 'to'].map((name, index) => ({
      name, defaultValue: { type: 'integer', value: String(index + 1) },
    }));
    const first = read.parse(await remote.invoke(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, {
      label: 'Report range', connectionRef, sql, parameters,
    }));
    const verified = read.parse(await remote.invoke(SAVED_DATABASE_QUERY_VERIFY_ACTION_LOCAL_ID_V1, ref(first)));
    expect(verified).toMatchObject({ status: 'verified', parameters });
    const console = instance.console(targetKey);
    await act(async () => { await console.openSaved({ ...verified, sql }); });
    await settle();

    await page.press(await page.getByRole('button', { name: 'More' }));
    await page.press(await page.getByRole('button', { name: 'Edit parameter defaults' }));
    await act(async () => typeInto('Name', 'Renamed report'));
    await act(async () => control.press('Save query'));
    await settle();

    const saved = read.parse(console.saved.get('saved'));
    expect(await remote.invoke(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, ref(saved))).toMatchObject({
      ...ref(verified), label: 'Renamed report', status: 'verified', sql, parameters,
    });
  });

  it.each([
    {
      dialect: 'BigQuery positional', address: 'bigquery://fixture',
      sql: 'SELECT ? AS period, ? AS region',
      aliasEdit: 'SELECT ? AS selected_period, ? AS region',
      placeholderEdit: "SELECT ? AS selected_period, '?' AS region",
      retained: [0], added: [], positional: true,
    },
    {
      dialect: 'BigQuery named', address: 'bigquery://fixture',
      sql: 'SELECT @period AS period, @region AS region, @limit_value AS row_limit',
      aliasEdit: 'SELECT @period AS selected_period, @region AS region, @limit_value AS row_limit',
      placeholderEdit: "SELECT @`region` AS region, @period AS selected_period, @category AS category, '''it's @limit_value''' AS row_limit",
      retained: [1, 0], added: [{ name: 'category' }], positional: false,
    },
    {
      dialect: 'SQLite named', address: undefined,
      sql: 'SELECT :period AS period, :region AS region, :limit_value AS row_limit',
      aliasEdit: 'SELECT :period AS selected_period, :region AS region, :limit_value AS row_limit',
      placeholderEdit: "SELECT :region AS region, :period AS selected_period, :category AS category, ':limit_value' AS row_limit",
      retained: [1, 0], added: [{ name: 'category' }], positional: false,
    },
  ])('reopens edited $dialect drafts with the matching parameter definitions', async ({
    address, sql, aliasEdit, placeholderEdit, retained, added, positional,
  }) => {
    const remote = await daemon(undefined, false, address);
    const listing = await remote.invoke(databaseActionLocalIdV1(DATABASE_TARGETS_LIST_ACTION_ID_V1), {
      scope: { kind: 'catalog', projectKey: 'project' },
    }) as { targets: DatabaseDescriptorV1[] };
    const descriptor = listing.targets[0];
    expect(descriptor?.engine).toBe(address ? 'bigquery' : 'sqlite');
    const { page, control, instance, targetKey } = await mountConsole({ sql, remote, descriptor });
    const console = instance.console(targetKey);
    const read = SavedDatabaseQueryReadResultV1Schema;
    const ref = ({ ownerAccountId, rowId, revision }: ReturnType<typeof read.parse>) => ({ ownerAccountId, rowId, revision });
    const parameters = [
      { name: 'period', defaultValue: { type: 'integer', value: '7' } },
      { name: 'region', defaultValue: { type: 'text', value: 'north' } },
      ...(!positional ? [{ name: 'limit_value', defaultValue: { type: 'integer', value: '20' } }] : []),
    ];
    const first = read.parse(await remote.invoke(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, {
      label: 'Report', connectionRef, sql, parameters,
    }));
    const open = async (query: ReturnType<typeof read.parse>) => {
      const saved = read.parse(await remote.invoke(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, ref(query)));
      if (saved.sql === undefined) throw new Error('Expected the saved SQL');
      const savedSql = saved.sql;
      await act(async () => { await console.openSaved({ ...saved, sql: savedSql }); });
      await settle();
    };
    const saveEdit = async (text: string) => {
      await act(async () => console.setEditorText(text));
      await page.press(await page.getByRole('button', { name: 'Save query' }));
      await settle();
      await act(async () => control.press('Save query'));
      await settle();
      const saved = read.parse(console.saved.get('saved'));
      return read.parse(await remote.invoke(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, ref(saved)));
    };
    await open(first);
    const aliasRevision = await saveEdit(aliasEdit);
    expect.soft(aliasRevision).toMatchObject({ revision: 2, status: 'draft', sql: aliasEdit, parameters });
    // Reopen the original revision so the second edit checks removal and reordering independently.
    await open(first);
    const editedParameters = [...parameters];
    if (!address) {
      await act(async () => console.setStatementInputs(0, [{ type: 'integer', text: '9' }]));
      editedParameters[0] = { name: 'period', defaultValue: { type: 'integer', value: '9' } };
    }
    const next = await saveEdit(placeholderEdit);
    expect(next).toMatchObject({ revision: 3, status: 'draft', sql: placeholderEdit,
      parameters: [...retained.map(index => editedParameters[index]), ...added] });
  });

  it('saves edited SQL from the older Verified tab as the next draft', async () => {
    const sql = 'SELECT ?1 AS original_period';
    const newerSql = 'SELECT ?1 AS newer_period';
    const editedSql = 'SELECT ?1 AS edited_period';
    const parameters = [{ name: 'period', defaultValue: { type: 'text', value: 'monthly' } }];
    const audience = { kind: 'team', teamId: 'analytics' };
    const read = SavedDatabaseQueryReadResultV1Schema;
    const ref = ({ ownerAccountId, rowId, revision }: ReturnType<typeof read.parse>) => ({ ownerAccountId, rowId, revision });
    let history: { verified: ReturnType<typeof ref>; draft: ReturnType<typeof ref> } | undefined;
    const { page, control, remote, instance, targetKey } = await mountConsole({
      sql: '', showRail: true, holdSqliteConnection: true,
      async seedSavedQueries(remote) {
        const input = { label: 'Report period', connectionRef, sql, parameters };
        const verified = ref(read.parse(await remote.invoke('queries/save', input)));
        await remote.invoke('queries/share', { query: verified, audience });
        await remote.invoke('queries/verify', verified);
        const draft = ref(read.parse(await remote.invoke('queries/save', {
          ...input, previous: verified, sql: newerSql,
          parameters: [{ name: 'newer_period', defaultValue: { type: 'text', value: 'weekly' } }],
        })));
        expect(draft.revision).toBe(2);

        await expect(remote.invoke('queries/save', { ...input, previous: verified, label: 'Renamed report' }))
          .resolves.toMatchObject({ ...verified, label: 'Renamed report', status: 'verified', visibility: 'shared' });
        const member = { accountId: 'analytics-member', access: 'view' } as const;
        await expect(remote.invoke('queries/read', verified, member)).resolves.toMatchObject({ access: 'view' });
        await expect(remote.invoke('queries/save', { ...input, previous: verified, sql: editedSql }, member))
          .rejects.toMatchObject({ code: 'database_saved_query_revision_unavailable' });
        history = { verified, draft };
      },
    });
    if (!history) throw new Error('Expected both earlier revisions');
    const { verified, draft } = history;
    const verifiedBefore = await remote.queryRows.get(verified.rowId);
    const draftBefore = await remote.queryRows.get(draft.rowId);
    expect(draftBefore?.value[SAVED_DATABASE_QUERY_EXECUTABLE_SUPERSEDED_FIELD_V1]).toBeUndefined();

    const console = instance.console(targetKey);
    await page.press(await page.getByRole('button', { name: 'Renamed reportVerified · revision 1' }));
    await settle();
    expect(console.saved.get('saved')).toMatchObject({ ...verified, sql, status: 'verified' });
    await act(async () => console.setText(editedSql));
    await settle();
    await page.press(await page.getByRole('button', { name: 'Save query' }));
    await settle();
    await act(async () => control.press('Save query'));
    await settle();

    expect(console.saved.get('saved')).toMatchObject({ revision: 3, sql: editedSql, status: 'draft', parameters, visibility: 'private' });
    expect(await page.queryByText('Save this query')).toBeUndefined();
    expect(document.querySelector('[data-testid="saved-query-console"]')?.textContent).toContain('Draft · revision 3');
    const saved = read.parse(console.saved.get('saved'));
    expect(await remote.invoke('queries/read', ref(saved))).toMatchObject({
      queryId: verifiedBefore?.value.body.queryId, revision: 3, sql: editedSql, parameters, visibility: 'private',
    });
    expect(await remote.queryRows.get(verified.rowId)).toEqual(verifiedBefore);
    expect((await remote.queryRows.get(draft.rowId))?.value).toEqual({
      ...draftBefore?.value, [SAVED_DATABASE_QUERY_EXECUTABLE_SUPERSEDED_FIELD_V1]: true,
    });
    expect(remote.grants.map(({ rowId }) => rowId)).toEqual([verified.rowId]);
  });

  it('copies a teammate’s parameter definitions into a private draft when the reader edits an alias', async () => {
    const sql = 'SELECT ?1 AS period, ?2 AS region';
    const editedSql = 'SELECT ?1 AS reporting_period, ?2 AS region';
    const viewer = { accountId: 'viewer-account', access: 'view' } as const;
    const { page, control, remote, instance, targetKey } = await mountConsole({ sql, holdSqliteConnection: true });
    const read = SavedDatabaseQueryReadResultV1Schema;
    const parameters = [
      { name: 'period', defaultValue: { type: 'text', value: 'monthly' } },
      { name: 'region', defaultValue: { type: 'text', value: 'north' } },
    ];
    const original = read.parse(await remote.invoke(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, {
      label: 'Team report', connectionRef, sql, parameters,
    }));
    const originalRef = { ownerAccountId: original.ownerAccountId, rowId: original.rowId, revision: original.revision };
    await remote.invoke(SAVED_DATABASE_QUERY_SHARE_ACTION_LOCAL_ID_V1, {
      query: originalRef, audience: { kind: 'team', teamId: 'team-analytics' },
    });
    await remote.invoke(SAVED_DATABASE_QUERY_VERIFY_ACTION_LOCAL_ID_V1, originalRef);
    const shared = read.parse(await remote.invoke(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, originalRef, viewer));
    expect(shared).toMatchObject({ access: 'view', visibility: 'shared', status: 'verified', sql, parameters });

    const console = instance.console(targetKey);
    await act(async () => { await console.openSaved({ ...shared, sql }); });
    await act(async () => console.setEditorText(editedSql));
    await settle();
    const { invoke } = remote;
    vi.spyOn(remote, 'invoke').mockImplementation((action, input, requester) =>
      invoke(action, input, action === SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1 ? viewer : requester));
    await page.press(await page.getByRole('button', { name: 'Save query' }));
    await settle();
    await act(async () => control.press('Save query'));
    await settle();

    const copy = read.parse(console.saved.get('saved'));
    expect(copy).toMatchObject({
      ownerAccountId: viewer.accountId, revision: 1, access: 'owner', visibility: 'private', status: 'draft', sql: editedSql,
    });
    expect(copy.queryId).not.toBe(original.queryId);
    expect(remote.grants.map(({ rowId }) => rowId)).toEqual([original.rowId]);
    expect(copy.parameters).toEqual(parameters);
  });

  it.each([1, 2])('uses the saved default for untouched Console parameters when changing slot %s', async slot => {
    const sql = 'SELECT ?1 AS period, ?2 AS region';
    const { control, remote, instance, targetKey } = await mountConsole({ sql, holdSqliteConnection: true });
    const text = (value: string) => ({ type: 'text', value });
    const original = SavedDatabaseQueryReadResultV1Schema.parse(await remote.invoke('queries/save', {
      label: 'Report range', connectionRef, sql, parameters: [
        { name: '?1', defaultValue: text('monthly') },
        { name: '?2', defaultValue: text('north') },
      ],
    }));
    const console = instance.console(targetKey);
    await act(async () => { await console.openSaved({ ...original, sql }); });
    await settle();

    const run = async (period: string, region: string) => {
      await act(async () => control.press('Run'));
      await settle();
      expect(console.execution.get('run').result).toMatchObject({
        ok: true, provenance: { savedQuery: { revision: original.revision } },
        results: [{ rows: [{ cells: [text(period), text(region)] }] }],
      });
    };
    await act(async () => typeInto(`Value of ?${slot}`, 'override'));
    await run(slot === 1 ? 'override' : 'monthly', slot === 2 ? 'override' : 'north');

    const otherSlot = slot === 1 ? 2 : 1;
    await act(async () => typeInto(`Value of ?${otherSlot}`, ''));
    await run(slot === 1 ? 'override' : '', slot === 2 ? 'override' : '');
  });

  it('runs an unchanged Action-saved statement with a terminator and its saved default, including a selection', async () => {
    const sql = 'SELECT ?1 AS value;';
    const { control, remote, instance, targetKey } = await mountConsole({ sql: '', showRail: true, holdSqliteConnection: true });
    const saved = SavedDatabaseQueryReadResultV1Schema.parse(await remote.invoke(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, {
      label: 'Saved answer', connectionRef, sql, parameters: [{ name: 'value', defaultValue: { type: 'integer', value: '7' } }],
    }));
    const ref = { ownerAccountId: saved.ownerAccountId, rowId: saved.rowId, revision: saved.revision };
    await remote.invoke(SAVED_DATABASE_QUERY_VERIFY_ACTION_LOCAL_ID_V1, ref);
    const opened = SavedDatabaseQueryReadResultV1Schema.parse(await remote.invoke(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, ref));
    const { sql: openedSql } = opened;
    if (openedSql === undefined) throw new Error('The saved query read did not return SQL.');
    const console = instance.console(targetKey);
    await act(async () => { await console.openSaved({ ...opened, sql: openedSql }); });
    await settle();
    expect(console.text.get().sql).toBe(sql);
    expect.soft(document.querySelector('[data-testid="saved-query-console"]')?.textContent).toContain('Verified · revision 1');

    for (const end of [0, sql.length - 1]) {
      await act(async () => console.setSelection({ start: 0, end }));
      await act(async () => control.press('Run'));
      await settle();
      expect.soft(console.execution.get('run').result).toMatchObject({
        ok: true, provenance: { savedQuery: ref },
        results: [{ rows: [{ cells: [{ type: 'integer', value: '7' }] }] }],
      });
    }

    await act(async () => { await console.setText('SELECT 8 AS value;'); });
    await act(async () => console.setSelection({ start: 0, end: 0 }));
    await act(async () => control.press('Run'));
    await settle();
    const result = console.execution.get('run').result;
    expect(result).toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ type: 'integer', value: '8' }] }] }] });
    expect(result).not.toHaveProperty('provenance.savedQuery');
  });

  it('passes untouched saved defaults to Explain and Analyze', async () => {
    const sql = 'SELECT ?1 AS period, ?2 AS region';
    const { control, remote, instance, targetKey } = await mountConsole({ sql, holdSqliteConnection: true });
    const parameters = [{ type: 'text', value: 'monthly' }, { type: 'text', value: 'north' }];
    const saved = SavedDatabaseQueryReadResultV1Schema.parse(await remote.invoke('queries/save', {
      label: 'Report range', connectionRef, sql,
      parameters: parameters.map((defaultValue, index) => ({ name: `?${index + 1}`, defaultValue })),
    }));
    await act(async () => { await instance.console(targetKey).openSaved({ ...saved, sql }); });
    await settle();

    await act(async () => control.press('Explain'));
    await settle();
    expect(instance.console(targetKey).execution.get('run').result).toMatchObject({ ok: true, operation: 'statement.explain' });
    // SQLite refuses Analyze, so observe the actual Explain action inputs at the daemon boundary.
    await act(async () => control.press('Analyze'));
    await settle();
    expect(remote.invoked.filter(call => call.action.endsWith('statement/explain')).map(call => call.input)).toEqual([
      expect.objectContaining({ mode: 'plan', statement: { sql, parameters } }),
      expect.objectContaining({ mode: 'analyze', statement: { sql, parameters } }),
    ]);
  });

  it('runs a saved SQLite query with only the second native parameter slot', async () => {
    const sql = 'SELECT ?2 AS period';
    const { control, remote, instance, targetKey } = await mountConsole({ sql, holdSqliteConnection: true });
    const saved = SavedDatabaseQueryReadResultV1Schema.parse(await remote.invoke('queries/save', {
      label: 'Report with one numbered slot', connectionRef, sql,
      parameters: [{ name: 'period', defaultValue: { type: 'text', value: 'monthly' } }],
    }));
    const console = instance.console(targetKey);
    await act(async () => { await console.openSaved({ ...saved, sql }); });
    await settle();
    await act(async () => typeInto('Value of ?2', 'quarterly'));
    await act(async () => control.press('Run'));
    await settle();

    expect(console.execution.get('run').result).toMatchObject({
      ok: true, provenance: { savedQuery: { revision: saved.revision } },
      results: [{ rows: [{ cells: [{ type: 'text', value: 'quarterly' }] }] }],
    });
    await act(async () => { await console.openSaved({ ...saved, sql }); });
    await settle();
    await act(async () => control.press('Run'));
    await settle();
    const defaultResult = { ok: true, results: [{ rows: [{ cells: [{ type: 'text', value: 'monthly' }] }] }] };
    expect(console.execution.get('run').result).toMatchObject(defaultResult);
    await expect(remote.invoke(databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1), {
      operation: 'statement.run', mode: 'read', parameters: [],
      savedQuery: { ownerAccountId: saved.ownerAccountId, rowId: saved.rowId, revision: saved.revision },
    })).resolves.toMatchObject(defaultResult);
  });

  it('requires a value for a saved parameter without a default and accepts explicitly empty text', async () => {
    const sql = 'SELECT ?1 AS period, ?2 AS region';
    const { control, remote, instance, targetKey } = await mountConsole({ sql, holdSqliteConnection: true });
    const saved = SavedDatabaseQueryReadResultV1Schema.parse(await remote.invoke('queries/save', {
      label: 'Required period', connectionRef, sql,
      parameters: [{ name: 'period' }, { name: 'region', defaultValue: { type: 'text', value: 'north' } }],
    }));
    const console = instance.console(targetKey);
    await act(async () => { await console.openSaved({ ...saved, sql }); });
    await settle();
    await act(async () => typeInto('Value of ?2', 'south'));
    await act(async () => control.press('Run'));
    await settle();
    expect(console.execution.get('run').error?.code).toBe('database_saved_query_parameter_missing');
    expect(document.body.textContent).toContain('Fill in every value first, or choose NULL for an empty one.');
    expect(document.body.textContent).not.toContain('Nothing was changed.');
    await act(async () => typeInto('Value of ?1', 'weekly'));
    await act(async () => typeInto('Value of ?1', ''));
    await act(async () => control.press('Run'));
    await settle();
    expect(console.execution.get('run').result).toMatchObject({
      ok: true, results: [{ rows: [{ cells: [{ type: 'text', value: '' }, { type: 'text', value: 'south' }] }] }],
    });
  });

  it.skipIf(!process.env.HAPPIER_TEST_NATIVE_CLICKHOUSE_URL)('explains positional refusal and runs the suggested ClickHouse form', async () => {
    const address = process.env.HAPPIER_TEST_NATIVE_CLICKHOUSE_URL!;
    const remote = await daemon(undefined, true, address, clickHouseEngine);
    const { control, instance, targetKey } = await mountConsole({
      sql: 'SELECT toInt64(7) AS answer', remote, holdSqliteConnection: true,
      descriptor: { ...connectionDescriptor(), engine: 'clickhouse' },
    });
    const sql = 'SELECT toInt64(?) AS answer';
    const value = { type: 'integer', value: '7' } as const;
    await expect(remote.invoke(databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1), {
      operation: 'statement.run', mode: 'read', target: { kind: 'connection', ...connectionRef },
      statement: { sql, parameters: [value] },
    })).resolves.toMatchObject({ ok: false,
      code: 'database_operation_unavailable',
      reason: expect.stringContaining('without positional parameters'),
    });
    await act(async () => control.press('Run'));
    await settle();
    expect(instance.console(targetKey).execution.get('run').result).toMatchObject({
      ok: true, results: [{ rows: [{ cells: [value] }] }],
    });
  });

  it.each(['duckdb', 'bigquery'] as const)('runs a typed saved %s question through its provider', async (engine) => {
    const placeholder = engine === 'bigquery' ? '@day' : '$1';
    const requests: unknown[] = [];
    let address = 'bigquery://fixture@fixture-project?location=EU';
    if (engine === 'duckdb') {
      const directory = await mkdtemp(join(tmpdir(), 'dbw-duckdb-journey-'));
      cleanups.push(() => rm(directory, { recursive: true, force: true }));
      const file = join(directory, 'owned.duckdb');
      await seedDuckDbFixture(file);
      address = pathToFileURL(file).href.replace(/^file:/, 'duckdb:');
    } else {
      vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
        expect(url.origin).toBe('https://bigquery.googleapis.com');
        if (url.pathname.endsWith('/jobs') && init.method === 'POST') {
          const body = JSON.parse(String(init.body));
          if (body.configuration?.dryRun) return Response.json({ statistics: { query: { statementType: 'SELECT' } } });
          requests.push(body);
          const reason = body.configuration?.query.query === 'SELECT @from, @from, ?' ? 'invalidQuery' : 'bytesBilledLimitExceeded';
          return Response.json({ error: { errors: [{ reason }] } }, { status: 400 });
        }
        throw new Error('Unexpected BigQuery request');
      });
      cleanups.push(async () => { vi.unstubAllGlobals(); });
    }
    const remote = await daemon(undefined, true, address, engine === 'duckdb' ? duckDbEngine : bigQueryEngine);
    const { control, page, instance, targetKey } = await mountConsole({
      sql: '', remote, holdSqliteConnection: true,
      descriptor: { ...connectionDescriptor(), engine },
    });
    const console = instance.console(targetKey);
    const integer = (value: string) => ({ type: 'integer', value } as const);
    const expected = (sql: string, value: string, result: unknown, moved = false) => {
      if (engine === 'bigquery') {
        expect(requests.splice(0)).toMatchObject([{ configuration: { query: {
          query: sql, parameterMode: 'NAMED',
          queryParameters: [{ name: 'day', parameterType: { type: 'INT64' }, parameterValue: { value } }],
        } } }]);
      } else {
        expect(result).toMatchObject({ ok: true, results: [{ rows: [{ cells: [
          ...(moved ? [integer('1')] : []), integer(value), integer(value),
        ] }] }] });
      }
    };

    const run = async () => {
      await act(async () => control.press('Run'));
      await settle();
      return console.execution.get('run');
    };
    const read = SavedDatabaseQueryReadResultV1Schema;
    const save = async (first = false) => {
      await page.press(await page.getByRole('button', { name: 'Save query' }));
      await settle();
      if (first) await act(async () => typeInto('Name', 'Typed question'));
      await act(async () => control.press('Save query'));
      await settle();
      return read.parse(console.saved.get('saved'));
    };
    const reopen = async ({ ownerAccountId, rowId, revision }: ReturnType<typeof read.parse>) => {
      await act(async () => console.newQuery());
      const saved = read.parse(await remote.invoke(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, { ownerAccountId, rowId, revision }));
      if (saved.sql === undefined) throw new Error('Expected the saved SQL');
      const sql = saved.sql;
      await act(async () => console.openSaved({ ...saved, sql }));
      await settle();
    };
    const originalSql = `SELECT ${placeholder} AS answer, ${placeholder} AS again`;
    const movedSql = originalSql.replace('SELECT ', 'SELECT 1 AS marker, ');
    const edit = async (sql: string) => {
      await act(async () => console.setText(sql));
      await settle();
    };
    const field = `Value of ${placeholder}`;
    await edit(originalSql);
    await page.getByRole('textbox', { name: field });
    await page.press(await page.getByRole('button', { name: `Type of ${placeholder}: text` }));
    await settle();
    await page.press(await page.getByRole('menuitemradio', { name: 'integer' }));
    await settle();
    await act(async () => typeInto(field, '7'));
    expected(originalSql, '7', (await run()).result);
    const first = await save(true);
    await reopen(first);
    expected(originalSql, '7', (await run()).result);
    await act(async () => typeInto(field, '9'));
    expected(originalSql, '9', (await run()).result);
    await edit(movedSql);
    const moved = await save();
    expect(moved.revision).toBe(first.revision + 1);
    await reopen(moved);
    expected(movedSql, '9', (await run()).result, true);

    await edit(movedSql.replace(' AS answer', ' AS cleared_answer'));
    await act(async () => typeInto(field, ''));
    expect((await run()).error?.code).toBe('invalid_parameters');
    expect(requests).toEqual([]);
    const cleared = await save();
    expect(cleared.parameters).toEqual([{ name: engine === 'bigquery' ? 'day' : placeholder }]);
    await reopen(cleared);
    expect((await run()).error?.code).toBe('database_saved_query_parameter_missing');
    expect(requests).toEqual([]);

    if (engine === 'bigquery') {
      await act(async () => console.newQuery());
      const mixed = 'SELECT @from, @from, ?';
      await edit(mixed);
      await act(async () => typeInto('Value of @from', 'left'));
      await act(async () => typeInto('Value of ?', 'right'));
      expect((await run()).result).toMatchObject({ ok: false });
      expect(requests.splice(0)).toMatchObject([{ configuration: { query: {
        query: mixed, parameterMode: 'NAMED',
        queryParameters: [
          { name: 'from', parameterValue: { value: 'left' } },
          { parameterValue: { value: 'right' } },
        ],
      } } }]);
    }
  });

  it.each([
    { engine: 'sqlite', address: undefined, placeholder: '?1', expression: '?1' },
    ...(process.env.HAPPIER_TEST_NATIVE_POSTGRES_URL ? [{
      engine: 'postgresql', address: process.env.HAPPIER_TEST_NATIVE_POSTGRES_URL,
      placeholder: '$1', expression: '$1::bigint',
    }] : []),
  ] as const)('runs, saves and reopens a typed $engine question, including a moved and cleared parameter', async ({ engine, address, placeholder, expression }) => {
    const remote = await daemon(undefined, true, address);
    const { control, page, instance, targetKey } = await mountConsole({
      sql: '', remote, holdSqliteConnection: true, descriptor: { ...connectionDescriptor(), engine },
    });
    const console = instance.console(targetKey);
    const run = async () => {
      await act(async () => control.press('Run'));
      await settle();
      return console.execution.get('run');
    };
    const expectValue = async (value: string, moved = false) => {
      expect((await run()).result).toMatchObject({
        ok: true, results: [{ rows: [{ cells: [
          ...(moved ? [{ type: 'integer', value: '1' }] : []),
          { type: 'integer', value },
        ] }] }],
      });
    };
    const save = async (first = false) => {
      await page.press(await page.getByRole('button', { name: 'Save query' }));
      await settle();
      if (first) await act(async () => typeInto('Name', 'Typed question'));
      await act(async () => control.press('Save query'));
      await settle();
      return SavedDatabaseQueryReadResultV1Schema.parse(console.saved.get('saved'));
    };
    const reopen = async ({ ownerAccountId, rowId, revision }: Awaited<ReturnType<typeof save>>) => {
      await act(async () => console.newQuery());
      const query = SavedDatabaseQueryReadResultV1Schema.parse(await remote.invoke(
        SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, { ownerAccountId, rowId, revision },
      ));
      if (query.sql === undefined) throw new Error('Expected the saved SQL');
      const sql = query.sql;
      await act(async () => console.openSaved({ ...query, sql }));
      await settle();
    };

    await act(async () => {
      await console.setText(`SELECT ${expression} AS answer`);
      console.setStatementInputs(0, [{ type: 'integer', text: '7' }]);
    });
    await expectValue('7');
    const first = await save(true);
    await reopen(first);
    await expectValue('7');
    await act(async () => typeInto(`Value of ${placeholder}`, '9'));
    await expectValue('9');

    await act(async () => console.setText(`SELECT 1 AS marker, ${expression} AS answer`));
    await settle();
    const moved = await save();
    await reopen(moved);
    await expectValue('9', true);

    await act(async () => console.setText(`SELECT 1 AS marker, ${expression} AS cleared_answer`));
    await settle();
    await act(async () => typeInto(`Value of ${placeholder}`, ''));
    expect((await run()).error?.code).toBe('invalid_parameters');
    const cleared = await save();
    expect(cleared.parameters).toEqual([{ name: placeholder }]);
    await reopen(cleared);
    expect((await run()).error?.code).toBe('database_saved_query_parameter_missing');
  });

  it('keeps the saved default when editing the statement around an unchanged parameter', async () => {
    const sql = 'SELECT ?1 AS original';
    const { page, control, remote, instance, targetKey } = await mountConsole({ sql, holdSqliteConnection: true });
    const defaultValue = { type: 'text', value: 'monthly' };
    const original = SavedDatabaseQueryReadResultV1Schema.parse(await remote.invoke('queries/save', {
      label: 'Parameterized answer', connectionRef, sql, parameters: [{ name: '?1', defaultValue }],
    }));
    await act(async () => { await instance.console(targetKey).openSaved({ ...original, sql }); });
    await act(async () => instance.console(targetKey).setText('SELECT ?1 AS updated'));
    await settle();
    await page.press(await page.getByRole('button', { name: 'Save query' }));
    await settle();
    await act(async () => control.press('Save query'));
    await settle();

    expect(await page.getByText('Draft · revision 2')).toBeTruthy();
    const revision = instance.console(targetKey).saved.get('saved');
    expect(revision?.parameters).toEqual([{ name: '?1', defaultValue }]);
    await act(async () => control.press('Run'));
    await settle();
    expect(instance.console(targetKey).execution.get('run').result).toMatchObject({
      ok: true,
      provenance: { savedQuery: { revision: 2 } },
      results: [{ rows: [{ cells: [defaultValue] }] }],
    });
  });

  it('keeps an existing saved query usable by a date-range View after editing a default', async () => {
    const sql = 'SELECT ?1 AS end_ms, ?2 AS start_ms, ?3 AS label';
    const { page, control, remote, instance, targetKey } = await mountConsole({ sql });
    const original = SavedDatabaseQueryReadResultV1Schema.parse(await remote.invoke('queries/save', {
      label: 'Report range', connectionRef, sql,
      parameters: [
        { name: 'to', defaultValue: { type: 'integer', value: '2' } },
        { name: 'from', defaultValue: { type: 'integer', value: '1' } },
        { name: 'label', defaultValue: { type: 'text', value: 'Monthly' } },
      ],
    }));
    const from = Date.UTC(2026, 11, 1);
    const to = Date.UTC(2026, 11, 2);
    const runRange = async (query: typeof original) => remote.invoke(
      databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1),
      {
        operation: 'statement.run', mode: 'read', range: { from, to }, parameters: [],
        savedQuery: { ownerAccountId: query.ownerAccountId, rowId: query.rowId, revision: query.revision },
      },
    );
    const expectedRows = (label: string) => ({
      ok: true,
      results: [{ rows: [{ cells: [
        { type: 'integer', value: String(to) },
        { type: 'integer', value: String(from) },
        { type: 'text', value: label },
      ] }] }],
    });
    await expect(runRange(original)).resolves.toMatchObject(expectedRows('Monthly'));

    await act(async () => { await instance.console(targetKey).openSaved({ ...original, sql }); });
    await settle();
    const consoleInputs = new Set(document.querySelectorAll('input, textarea'));
    await page.press(await page.getByRole('button', { name: 'More' }));
    await page.press(await page.getByRole('button', { name: 'Edit parameter defaults' }));
    await settle();
    await act(async () => typeInto('Value of ?3', 'Weekly', consoleInputs));
    await act(async () => control.press('Save query'));
    await settle();

    const revision = SavedDatabaseQueryReadResultV1Schema.parse(instance.console(targetKey).saved.get('saved'));
    expect(revision).toMatchObject({ queryId: original.queryId, revision: 2 });
    await expect(runRange(revision)).resolves.toMatchObject(expectedRows('Weekly'));
  });

  it('lets a person name parameters from and to, so a date-range View fills them in, and keeps the names on an edit', async () => {
    const sql = 'SELECT ?1 AS start_ms, ?2 AS end_ms, ?3 AS label';
    const { page, control, remote, instance, targetKey } = await mountConsole({ sql });
    const zero = { type: 'integer', text: '0' } as const;
    await act(async () => instance.console(targetKey).setStatementInputs(0, [zero, zero, { type: 'text', text: 'Monthly' }]));
    await page.press(await page.getByRole('button', { name: 'Save query' }));
    await settle();
    await act(async () => typeInto('Name', 'Report range'));
    await act(async () => typeInto('Name of ?1', 'from'));
    await act(async () => typeInto('Name of ?2', 'to'));
    await act(async () => control.press('Save query'));
    await settle();

    const names = () => remote.invoked.filter(call => call.action === 'queries/save')
      .map(call => (call.input as { parameters: { name: string }[] }).parameters.map(parameter => parameter.name));
    expect(names()).toEqual([['from', 'to', '?3']]);
    const saved = SavedDatabaseQueryReadResultV1Schema.parse(instance.console(targetKey).saved.get('saved'));
    const range = { from: Date.UTC(2026, 11, 1), to: Date.UTC(2026, 11, 2) };
    await expect(remote.invoke(databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1), {
      operation: 'statement.run', mode: 'read', range, parameters: [],
      savedQuery: { ownerAccountId: saved.ownerAccountId, rowId: saved.rowId, revision: saved.revision },
    })).resolves.toMatchObject({ ok: true, results: [{ rows: [{ cells: [
      { type: 'integer', value: String(range.from) }, { type: 'integer', value: String(range.to) }, { type: 'text', value: 'Monthly' },
    ] }] }] });

    await page.press(await page.getByRole('button', { name: 'More' }));
    await page.press(await page.getByRole('button', { name: 'Edit parameter defaults' }));
    await settle();
    const nameOf = (placeholder: string) => document.querySelector<HTMLInputElement>(`input[aria-label="Name of ${placeholder}"]`)?.value;
    expect([nameOf('?1'), nameOf('?2'), nameOf('?3')]).toEqual(['from', 'to', '']);
    await act(async () => typeInto('Name of ?2', ''));
    await act(async () => control.press('Save query'));
    await settle();
    expect(names()[1]).toEqual(['from', '?2', '?3']);
  });

  it('names a parameter after the word in its SQL placeholder and leaves a numbered one as it is', async () => {
    const sql = 'SELECT :from AS a, @to AS b, $label AS c, $1 AS d, ?9 AS e';
    const { page, control, remote } = await mountConsole({ sql });
    await page.press(await page.getByRole('button', { name: 'Save query' }));
    await settle();
    await act(async () => typeInto('Name', 'Named placeholders'));
    await act(async () => control.press('Save query'));
    await settle();

    expect(remote.invoked.find(call => call.action === 'queries/save')?.input).toMatchObject({
      sql, parameters: [{ name: 'from' }, { name: 'to' }, { name: 'label' }, { name: '$1' }, { name: '?9' }],
    });
  });

  it('saves the full statement and its parameter definitions with a fragment selected', async () => {
    const sql = 'SELECT ?1 AS bound, 42 AS selected';
    const { page, control, remote, instance, targetKey } = await mountConsole({ sql });
    const offset = sql.indexOf('42');
    await act(async () => instance.console(targetKey).setSelection({ start: offset, end: offset + 2 }));

    await page.press(await page.getByRole('button', { name: 'Save query' }));
    await settle();
    await act(async () => typeInto('Name', 'Parameterized answer'));
    await act(async () => control.press('Save query'));
    await settle();

    const saved = remote.invoked.find(call => call.action === 'queries/save');
    expect(saved?.input).toMatchObject({ sql, parameters: [{ name: '?1' }] });
  });

  it('draws the saved-query menu where the phone navigation bar mounts it, outside the Workbench provider', async () => {
    const sql = 'SELECT 1 AS answer';
    const onHeaderCommit = vi.fn();
    const { remote, instance, targetKey } = await mountConsole({ sql, headerBar: true, onHeaderCommit });
    const saved = SavedDatabaseQueryReadResultV1Schema.parse(await remote.invoke('queries/save', {
      label: 'Answer', connectionRef, sql, parameters: [],
    }));
    const projection = vi.spyOn(transport, 'projectNativeJsonValueForTransport');
    onHeaderCommit.mockClear();
    try {
      await act(async () => { await instance.console(targetKey).openSaved({ ...saved, sql }); });
      await settle();
      const projections = projection.mock.calls.filter(([value]) => value && typeof value === 'object'
        && 'rowId' in value && value.rowId === saved.rowId && Object.keys(value).length === 3).length;
      console.info('Closed saved-query menu renders and projections', { commits: onHeaderCommit.mock.calls.length, projections });
      expect.soft(projections).toBe(0);
    } finally { projection.mockRestore(); }
    expect(headerBarMenu.current).not.toBeNull();
    const barHost = document.createElement('div');
    document.body.append(barHost);
    const bar = createRoot(barHost);
    try {
      await act(async () => bar.render(headerBarMenu.current));
      expect(barHost.querySelector('[aria-label="More"]')).not.toBeNull();
    } finally {
      await act(async () => bar.unmount());
      barHost.remove();
    }
  });

  it('lists the saved query\'s actions as rows of a phone header\'s "…", with no "More" menu inside it', async () => {
    // DBW ORCH 10:30 (design round 4): on a phone the saved query's "More" opened a second menu inside "…".
    const sql = 'SELECT 1 AS answer';
    const { page, control, remote, instance, targetKey } = await mountConsole({ sql, phone: true });
    const saved = SavedDatabaseQueryReadResultV1Schema.parse(await remote.invoke('queries/save', {
      label: 'Answer', connectionRef, sql, parameters: [],
    }));
    await act(async () => { await instance.console(targetKey).openSaved({ ...saved, sql }); });
    await settle();
    const header = document.querySelector('[data-testid="phone-navigation-actions"]');
    expect(header).not.toBeNull();
    expect(header?.querySelector('[aria-label="More"]')).toBeNull();
    for (const name of ['Create Data View', 'Share for viewing…', 'New query']) expect(header?.textContent).toContain(name);
    expect(control.presentation('Mark revision 1 Verified')).toBeDefined();
    // The form a row opens is the page's own sheet, so it outlives the "…" that closes on the press.
    await page.press(await page.getByRole('button', { name: 'Create Data View' }));
    await settle();
    expect(await page.getByText('Presentation')).toBeTruthy();
  });

  it('opens any earlier revision of the open query from its menu, so a Data View can use it', async () => {
    const read = SavedDatabaseQueryReadResultV1Schema;
    const sql = (revision: number) => `SELECT ?1 AS period, ${revision} AS answer`;
    const createAnalyticsView = vi.fn(() => ({ artifactId: 'data-view', revision: { headerVersion: 1, bodyVersion: 1 } }));
    const revisions: ReturnType<typeof read.parse>[] = [];
    const { page, control, remote, instance, targetKey } = await mountConsole({
      sql: '', showRail: true, holdSqliteConnection: true, createAnalyticsView,
      async seedSavedQueries(remote) {
        const save = async (label: string, revision: number, previous?: ReturnType<typeof read.parse>) =>
          read.parse(await remote.invoke(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, {
            label, connectionRef, sql: sql(revision), parameters: [{ name: 'period', defaultValue: { type: 'text', value: `value ${revision}` } }],
            ...(previous ? { previous: { ownerAccountId: previous.ownerAccountId, rowId: previous.rowId, revision: previous.revision } } : {}),
          }));
        const first = await save('Revenue by month', 1);
        const second = await save('Monthly revenue', 2, first);
        const third = await save('Monthly revenue', 3, second);
        for (const { ownerAccountId, rowId, revision } of [first, second]) {
          await remote.invoke(SAVED_DATABASE_QUERY_VERIFY_ACTION_LOCAL_ID_V1, { ownerAccountId, rowId, revision });
        }
        // Another query of the same name: its identity decides, never the label.
        await save('Monthly revenue', 9);
        revisions.push(first, second, third);
      },
    });
    const console = instance.console(targetKey);
    const listed = () => [...document.querySelectorAll<HTMLElement>('[role="button"]')]
      .map(row => row.textContent ?? '').filter(text => /revision \d/u.test(text));
    const chooser = ['Monthly revenueDraft · revision 3', 'Monthly revenueVerified · revision 2', 'Monthly revenueDraft · revision 1'];
    expect(listed()).toEqual(chooser);
    await page.press(await page.getByRole('button', { name: chooser[0]! }));
    await settle();
    // An unsaved edit gives way as it does when the chooser opens another saved query.
    await act(async () => console.setEditorText('SELECT 42'));
    await settle();

    await page.press(await page.getByRole('button', { name: 'More' }));
    await settle();
    await page.press(await page.getByRole('button', { name: 'Earlier revisions' }));
    await settle();
    expect(listed()).toEqual([...chooser, 'Draft · revision 3', 'Verified · revision 2', 'Verified · revision 1Revenue by month']);
    await page.press(await page.getByRole('button', { name: 'Verified · revision 1Revenue by month' }));
    await settle();

    expect(listed()).toEqual(chooser);
    expect(console.saved.get('saved')).toMatchObject({ rowId: revisions[0]!.rowId, revision: 1, status: 'verified',
      parameters: [{ name: 'period', defaultValue: { type: 'text', value: 'value 1' } }] });
    expect(console.text.get().sql).toBe(sql(1));
    expect(document.querySelector('[data-testid="saved-query-console"]')?.textContent).toContain('Verified · revision 1');

    await page.press(await page.getByRole('button', { name: 'More' }));
    await page.press(await page.getByRole('button', { name: 'Create Data View' }));
    await settle();
    await act(async () => control.press('Save Data View'));
    await settle();
    const { ownerAccountId, rowId } = revisions[0]!;
    expect(createAnalyticsView).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      source: expect.objectContaining({ savedQuery: { ownerAccountId, rowId, revision: 1 } }),
    }));
  });

  it('offers no earlier revisions for a query saved once or for a teammate’s query, and reads no list to decide it', async () => {
    const sql = 'SELECT 1 AS answer';
    const { page, remote, instance, targetKey } = await mountConsole({ sql });
    const only = SavedDatabaseQueryReadResultV1Schema.parse(await remote.invoke(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, {
      label: 'Answer', connectionRef, sql, parameters: [],
    }));
    for (const query of [only, { ...only, ownerAccountId: 'team-peer', access: 'view' as const, revision: 2 }]) {
      await act(async () => { await instance.console(targetKey).openSaved({ ...query, sql }); });
      await settle();
      await page.press(await page.getByRole('button', { name: 'More' }));
      await settle();
      expect(await page.getByRole('button', { name: 'New query' })).toBeTruthy();
      expect(await page.queryByRole('button', { name: 'Earlier revisions' })).toBeUndefined();
      await page.press(await page.getByRole('button', { name: 'More' }));
      await settle();
    }
    expect(remote.invoked.filter(call => call.action === SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1)).toEqual([]);
  });

  it('goes on to the next page of earlier revisions and repeats a page that failed', async () => {
    const read = SavedDatabaseQueryReadResultV1Schema;
    const sql = 'SELECT 3 AS answer';
    const { page, remote, instance, targetKey } = await mountConsole({ sql });
    let previous: ReturnType<typeof read.parse> | undefined;
    for (const revision of [1, 2, 3]) {
      previous = read.parse(await remote.invoke(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, {
        label: 'Answer', connectionRef, sql: `SELECT ${revision} AS answer`, parameters: [],
        ...(previous ? { previous: { ownerAccountId: previous.ownerAccountId, rowId: previous.rowId, revision: previous.revision } } : {}),
      }));
    }
    const { invoke } = remote;
    const lists: unknown[] = [];
    let failing = true;
    vi.spyOn(remote, 'invoke').mockImplementation(async (action, input, requester) => {
      const result = await invoke(action, action === SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1 ? { connectionRef } : input, requester);
      if (action !== SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1) return result;
      lists.push(input);
      const { queries } = result as { queries: JsonValue[] };
      if (!(input as { cursor?: string }).cursor) return { queries: queries.slice(0, 1), nextCursor: 'later' };
      if (failing) throw new PluginError({ code: 'collection_unavailable' });
      return { queries: queries.slice(1) };
    });
    await act(async () => { await instance.console(targetKey).openSaved({ ...previous!, sql }); });
    await settle();
    await page.press(await page.getByRole('button', { name: 'More' }));
    await settle();
    expect(lists).toEqual([]);
    await page.press(await page.getByRole('button', { name: 'Earlier revisions' }));
    await settle();
    expect(await page.getByRole('button', { name: 'Draft · revision 3' })).toBeTruthy();
    expect(await page.queryByRole('button', { name: 'Draft · revision 1' })).toBeUndefined();
    await page.press(await page.getByRole('button', { name: 'More saved queries' }));
    await settle();
    expect(await page.getByRole('button', { name: 'Draft · revision 3' })).toBeTruthy();
    failing = false;
    await page.press(await page.getByRole('button', { name: 'Try again' }));
    await settle();
    for (const revision of [3, 2, 1]) expect(await page.getByRole('button', { name: `Draft · revision ${revision}` })).toBeTruthy();
    expect(await page.queryByRole('button', { name: 'More saved queries' })).toBeUndefined();
    expect(lists).toEqual([{ connectionRef }, { connectionRef, cursor: 'later' }, { connectionRef, cursor: 'later' }]);
  });

  it('ends an edited defaults form when another saved query opens from the same rail', async () => {
    const sql = 'SELECT ?1 AS first_value';
    const otherSql = 'SELECT ?1 AS second_value';
    const { page, control, remote, instance, targetKey } = await mountConsole({ sql, showRail: true });
    const first = SavedDatabaseQueryReadResultV1Schema.parse(await remote.invoke('queries/save', {
      label: 'First report', connectionRef, sql,
      parameters: [{ name: '?1', defaultValue: { type: 'text', value: 'monthly' } }],
    }));
    const second = SavedDatabaseQueryReadResultV1Schema.parse(await remote.invoke('queries/save', {
      label: 'Second report', connectionRef, sql: otherSql,
      parameters: [{ name: '?1', defaultValue: { type: 'text', value: 'north' } }],
    }));
    const console = instance.console(targetKey);
    await act(async () => console.adoptSaved(first, sql));
    await settle();
    await page.press(await page.getByRole('button', { name: 'First reportDraft · revision 1' }));
    await settle();
    await page.press(await page.getByRole('button', { name: 'More' }));
    await page.press(await page.getByRole('button', { name: 'Edit parameter defaults' }));
    await settle();
    await act(async () => typeInto('Name', 'Unsubmitted first report'));
    await act(async () => typeInto('Value of ?1', 'quarterly'));
    expect(control.presentation('Save query')?.disabled).toBe(false);
    const beforeOpeningSecond = remote.invoked.length;

    await page.press(await page.getByRole('button', { name: 'Second reportDraft · revision 1' }));
    await settle();
    if (control.presentation('Save query')) {
      await act(async () => control.press('Save query'));
      await settle();
    }

    expect(remote.invoked.slice(beforeOpeningSecond).filter(call => call.action === 'queries/save')).toEqual([]);
    expect(control.presentation('Save query')).toBeUndefined();
    expect(console.saved.get('saved')).toMatchObject({ rowId: second.rowId, label: second.label, sql: otherSql });
  });

  it.each([
    { change: 'save', action: 'queries/save', start: 'Save query', after: 'another query' },
    { change: 'save', action: 'queries/save', start: 'Save query', after: 'a new query' },
    { change: 'verification', action: 'queries/verify', start: 'Mark revision 1 Verified', after: 'another query' },
    { change: 'deletion', action: 'queries/delete', start: 'Delete query', after: 'another query' },
  ])('keeps $after when the $change of the earlier one answers late', async ({ change, action, start, after }) => {
    const sql = 'SELECT ?1 AS region';
    const { page, control, remote, instance, targetKey } = await mountConsole({ sql: '', showRail: true, holdSqliteConnection: true });
    const save = async (label: string, value: string) => SavedDatabaseQueryReadResultV1Schema.parse(
      await remote.invoke('queries/save', { label, connectionRef, sql, parameters: [{ name: '?1', defaultValue: { type: 'text', value } }] }));
    const first = await save('First report', 'north');
    const second = await save('Second report', 'south');
    const console = instance.console(targetKey);
    await act(async () => { console.adoptSaved(second, sql); await console.openSaved({ ...first, sql }); });
    await settle();
    await page.press(await page.getByRole('button', { name: 'More' }));
    if (change === 'save') {
      await page.press(await page.getByRole('button', { name: 'Edit parameter defaults' }));
      await settle();
      await act(async () => typeInto('Value of ?1', 'west'));
    }
    const { invoke } = remote;
    const answer = createDeferred<void>();
    const changed = createDeferred<void>();
    vi.spyOn(remote, 'invoke').mockImplementation(async (name, input, shared) => {
      const result = await invoke(name, input, shared);
      if (name === action) {
        changed.resolve();
        await answer.promise;
      }
      return result;
    });
    let pressed!: ReturnType<typeof control.press>;
    await act(async () => { pressed = control.press(start); await changed.promise; });
    if (after === 'a new query') await act(async () => { await console.newQuery(); });
    else await page.press(await page.getByRole('button', { name: 'Second reportDraft · revision 1' }));
    await settle();
    await act(async () => { answer.resolve(); await pressed; });
    await settle();

    if (after === 'a new query') {
      expect(console.saved.get('saved')).toBeNull();
      expect(console.text.get().sql).toBe('');
    } else {
      expect(console.saved.get('saved')).toMatchObject({ rowId: second.rowId });
      await act(async () => control.press('Run'));
      await settle();
      expect(console.execution.get('run').result).toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ value: 'south' }] }] }] });
    }
    // The earlier change itself still counts.
    const rail = document.body.textContent ?? '';
    if (change === 'save') expect(rail).toContain('First reportDraft · revision 2');
    if (change === 'verification') expect(rail).toContain('First reportVerified · revision 1');
    if (change === 'deletion') expect(rail).not.toContain('First report');
  });

  it('keeps the query opened last, and what was typed in it, when an earlier one answers late', async () => {
    const { page, remote, instance, targetKey } = await mountConsole({ sql: '', showRail: true });
    const save = async (label: string, sql: string) => SavedDatabaseQueryReadResultV1Schema.parse(
      await remote.invoke('queries/save', { label, connectionRef, sql, parameters: [] }));
    const first = await save('First report', 'SELECT 1');
    const second = await save('Second report', 'SELECT 2');
    const console = instance.console(targetKey);
    await act(async () => console.adoptSaved(second, 'SELECT 2'));
    await settle();
    const { invoke } = remote;
    const firstAnswer = createDeferred<void>();
    vi.spyOn(remote, 'invoke').mockImplementation(async (action, input, shared) => {
      const result = await invoke(action, input, shared);
      if (action === 'queries/read' && (input as { rowId: string }).rowId === first.rowId) await firstAnswer.promise;
      return result;
    });
    await page.press(await page.getByRole('button', { name: 'First reportDraft · revision 1' }));
    await page.press(await page.getByRole('button', { name: 'Second reportDraft · revision 1' }));
    await settle();
    expect(console.text.get().sql).toBe('SELECT 2');
    await act(async () => { await console.setText('SELECT 2 + 40'); });

    await act(async () => firstAnswer.resolve());
    await settle();

    expect(remote.invoked.filter(call => call.action === 'queries/read')).toHaveLength(2);
    expect(console.saved.get('saved')).toMatchObject({ rowId: second.rowId });
    expect(console.text.get().sql).toBe('SELECT 2 + 40');
  });

  it('keeps the rows of edited SQL when that SQL is saved as the next revision', async () => {
    const sql = 'SELECT 1 AS answer';
    const editedSql = 'SELECT 2 AS answer';
    const { page, control, remote, instance, targetKey } = await mountConsole({ sql, holdSqliteConnection: true });
    const original = SavedDatabaseQueryReadResultV1Schema.parse(await remote.invoke(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, {
      label: 'Answer', connectionRef, sql, parameters: [],
    }));
    const console = instance.console(targetKey);
    await act(async () => { await console.openSaved({ ...original, sql }); });
    await act(async () => console.setEditorText(editedSql));
    await settle();
    await act(async () => control.press('Run'));
    await settle();
    await page.press(await page.getByRole('button', { name: 'Save query' }));
    await settle();
    await act(async () => control.press('Save query'));
    await settle();
    expect(console.saved.get('saved')).toMatchObject({ revision: 2, sql: editedSql });
    expect(console.execution.get('run').result).toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ type: 'integer', value: '2' }] }] }] });
  });

  it('saves no default for a text value cleared in the save form itself', async () => {
    const sql = 'SELECT ?1 AS period, ?2 AS region';
    const { page, control, remote, instance, targetKey } = await mountConsole({ sql, holdSqliteConnection: true });
    const read = SavedDatabaseQueryReadResultV1Schema;
    const original = read.parse(await remote.invoke(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, {
      label: 'Report range', connectionRef, sql, parameters: [
        { name: 'period', defaultValue: { type: 'text', value: 'monthly' } },
        { name: 'region', defaultValue: { type: 'text', value: 'north' } },
      ],
    }));
    const console = instance.console(targetKey);
    await act(async () => { await console.openSaved({ ...original, sql }); });
    await settle();
    await page.press(await page.getByRole('button', { name: 'More' }));
    await page.press(await page.getByRole('button', { name: 'Edit parameter defaults' }));
    await settle();
    await act(async () => typeInto('Value of ?1', ''));
    await act(async () => control.press('Save query'));
    await settle();
    const { ownerAccountId, rowId, revision } = read.parse(console.saved.get('saved'));
    const saved = read.parse(await remote.invoke(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, { ownerAccountId, rowId, revision }));
    expect(saved.parameters).toEqual([{ name: 'period' }, { name: 'region', defaultValue: { type: 'text', value: 'north' } }]);
  });

  it.each([
    { name: 'first save with a different default', nextDefault: 'south', override: true, keepPage: false, firstSave: true },
    { name: 'first save with the same default', nextDefault: 'north', override: true, keepPage: true, firstSave: true },
    { name: 'changed inherited default', nextDefault: 'south', override: false, keepPage: false },
    { name: 'override across a changed default', nextDefault: 'south', override: true, keepPage: true },
    { name: 'unchanged inherited default', nextDefault: 'north', override: false, keepPage: true },
  ])('adopts a Save after a pageable raw Run ($name)', async ({ nextDefault, override, keepPage, firstSave }) => {
    const sql = 'SELECT id FROM items WHERE region = ?1 ORDER BY id';
    const draft = sql.replace('SELECT id', 'SELECT id AS report_id');
    const { page, control, remote, instance, targetKey } = await mountConsole({
      sql, holdSqliteConnection: true,
      setupDatabase(database) {
        database.exec(`CREATE TABLE items (id INTEGER NOT NULL, region TEXT NOT NULL);
          WITH RECURSIVE numbers(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM numbers WHERE i < ${CONSOLE_RESULT_PAGE_ROWS + 1})
          INSERT INTO items SELECT i, 'north' FROM numbers UNION ALL SELECT -i, 'south' FROM numbers;`);
      },
    });
    const original = SavedDatabaseQueryReadResultV1Schema.parse(await remote.invoke(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, {
      label: 'Report range', connectionRef, sql,
      parameters: [{ name: 'region', defaultValue: { type: 'text', value: 'north' } }],
    }));
    const console = instance.console(targetKey);
    if (!firstSave) await act(async () => { await console.openSaved({ ...original, sql }); });
    await act(async () => { await console.setText(draft); });
    await settle();
    if (override) {
      await act(async () => typeInto('Value of ?1', 'nort'));
      await act(async () => typeInto('Value of ?1', 'north'));
    }
    await act(async () => control.press('Run'));
    await settle();

    const result = () => console.execution.get('run').result;
    const expectRow = (value: string) => expect(result()).toMatchObject({
      ok: true, results: [{ rows: expect.arrayContaining([{ cells: [{ type: 'integer', value }] }]) }],
    });
    expectRow('1');
    expect(result()).not.toHaveProperty('provenance.savedQuery');
    expect(control.presentation('Next page')).toBeDefined();

    if (!firstSave) await page.press(await page.getByRole('button', { name: 'More' }));
    await page.press(await page.getByRole('button', { name: 'Save query' }));
    await settle();
    if (firstSave) await act(async () => typeInto('Name', 'New report range'));
    await act(async () => typeInto('Value of ?1', nextDefault));
    await act(async () => control.press('Save query'));
    await settle();
    expect(console.saved.get('saved')).toMatchObject({
      revision: firstSave ? 1 : 2, sql: draft, parameters: [{ defaultValue: { type: 'text', value: nextDefault } }],
    });

    if (keepPage) {
      expectRow('1');
      expect(control.presentation('Next page')).toBeDefined();
      await act(async () => control.press('Next page'));
      await settle();
      expectRow(String(CONSOLE_RESULT_PAGE_ROWS + 1));
    } else {
      expect.soft(result()).toBeUndefined();
      expect.soft(control.presentation('Next page')).toBeUndefined();
      await act(async () => control.press('Run'));
      await settle();
      expectRow(String(-(CONSOLE_RESULT_PAGE_ROWS + 1)));
      expect(result()).toMatchObject({ provenance: { savedQuery: { revision: firstSave ? 1 : 2 } } });
    }
  });

  it('detaches a paged result after saving new defaults and keeps it through a rename and Verify', async () => {
    const sql = 'SELECT ?1 AS period, i FROM items ORDER BY i';
    const { page, control, remote, instance, targetKey } = await mountConsole({
      sql, holdSqliteConnection: true,
      setupDatabase(database) {
        database.exec(`CREATE TABLE items (i INTEGER NOT NULL);
          WITH RECURSIVE numbers(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM numbers WHERE i < ${CONSOLE_RESULT_PAGE_ROWS + 1})
          INSERT INTO items SELECT i FROM numbers;`);
      },
    });
    const read = SavedDatabaseQueryReadResultV1Schema;
    const original = read.parse(await remote.invoke(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, {
      label: 'Report range', connectionRef, sql,
      parameters: [{ name: 'period', defaultValue: { type: 'text', value: 'monthly' } }],
    }));
    const console = instance.console(targetKey);
    const write = console.run();
    await act(async () => {
      await instance.navigate({ mode: 'console' });
      await console.setText('UPDATE items SET i = NULL');
      console.setMode('write');
      await write.controller.prepare({ signal: write.signal! });
      await console.openSaved({ ...original, sql });
    });
    await settle();
    await act(async () => write.controller.onSettled({ ok: true, result: { ok: false, status: 'failed', code: 'database_engine_error',
      cause: { source: 'engine', code: 'SQLITE_CONSTRAINT_NOTNULL', message: 'A required value was missing' } } }));
    await settle();
    await act(async () => typeInto('Value of ?1', 'typed period'));
    await act(async () => control.press('Run'));
    await settle();

    const countLabel = `Showing the first ${CONSOLE_RESULT_PAGE_ROWS} rows`;
    const expectPage = async () => {
      expect(console.execution.get('run').result).toMatchObject({
        ok: true, provenance: { savedQuery: { revision: 1 } },
        results: [{ rows: expect.arrayContaining([{ cells: [{ type: 'text', value: 'typed period' }, { type: 'integer', value: '1' }] }]) }],
      });
      expect(document.body.textContent).toContain(countLabel);
      expect(control.presentation('Next page')).toBeDefined();
    };
    const editDefaults = async () => {
      await page.press(await page.getByRole('button', { name: 'More' }));
      await page.press(await page.getByRole('button', { name: 'Edit parameter defaults' }));
      await settle();
    };
    const save = async () => {
      await act(async () => control.press('Save query'));
      await settle();
    };
    await expectPage();

    await editDefaults();
    await act(async () => typeInto('Name', 'Renamed report'));
    await save();
    expect(console.saved.get('saved')).toMatchObject({ label: 'Renamed report', revision: 1 });
    await expectPage();

    await page.press(await page.getByRole('button', { name: 'More' }));
    await act(async () => control.press('Mark revision 1 Verified'));
    await settle();
    expect(await page.getByText('Verified · revision 1')).toBeTruthy();
    await expectPage();

    await editDefaults();
    await act(async () => typeInto('Value of ?1', 'quarterly'));
    await save();

    expect(await page.getByText('Draft · revision 2')).toBeTruthy();
    expect.soft(console.execution.get('run').result).toBeUndefined();
    expect.soft(document.body.textContent).not.toContain(countLabel);
    expect.soft(control.presentation('Next page')).toBeUndefined();
    expect(console.readStatementInputs(0, console.selectedStatements('read')[0]!.slots))
      .toEqual([{ type: 'text', text: 'typed period' }]);
    await act(async () => control.press('Run'));
    await settle();
    expect(console.execution.get('run').result).toMatchObject({ ok: true, provenance: { savedQuery: { revision: 2 } } });
    await act(async () => console.closeSaved());
    await settle();
    expect(console.execution.get('run').error).toMatchObject({ code: 'database_engine_error', sentAsWrite: true });
  });

  it.each(['settled', 'pending'] as const)('starts a new query without the %s read, its next page or its parameter values', async state => {
    const sql = 'SELECT ?1 AS bound, i FROM items ORDER BY i';
    const { page, control, remote, instance, targetKey } = await mountConsole({
      sql: '', showRail: true, holdSqliteConnection: true,
      setupDatabase(database) {
        database.exec(`CREATE TABLE items (i INTEGER);
          WITH RECURSIVE numbers(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM numbers WHERE i < ${CONSOLE_RESULT_PAGE_ROWS + 1})
          INSERT INTO items SELECT i FROM numbers;`);
      },
      async seedSavedQueries(remote) {
        await remote.invoke(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, {
          label: 'Report', connectionRef, sql, parameters: [{ name: 'bound' }],
        });
      },
    });
    const runAction = databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1);
    const answered = createDeferred<void>();
    const deliver = createDeferred<void>();
    const { invoke } = remote;
    vi.spyOn(remote, 'invoke').mockImplementation(async (action, input, shared) => {
      const result = await invoke(action, input, shared);
      if (state === 'pending' && action === runAction) {
        answered.resolve();
        await deliver.promise;
      }
      return result;
    });

    await page.press(await page.getByRole('button', { name: 'ReportDraft · revision 1' }));
    await settle();
    await act(async () => typeInto('Value of ?1', 'typed value'));
    let run: Promise<void> | undefined;
    try {
      await act(async () => {
        run = control.press('Run');
        await (state === 'pending' ? answered.promise : run);
      });
      await settle();
      if (state === 'settled') expect(control.presentation('Next page')).toBeDefined();

      await page.press(await page.getByRole('button', { name: 'More' }));
      await page.press(await page.getByRole('button', { name: 'New query' }));
    } finally {
      await act(async () => { deliver.resolve(); await run; });
    }
    await settle();

    const console = instance.console(targetKey);
    expect(console.text.get().sql).toBe('');
    expect.soft(console.execution.get('run').result).toBeUndefined();
    expect.soft(control.presentation('Next page')).toBeUndefined();
    await act(async () => { await console.setText('SELECT ?1'); });
    const field = document.querySelector<HTMLInputElement>('input[aria-label="Value of ?1"]');
    expect(field?.value).toBe('');
  });

  it('does not send the first saved query when its connection opens after selecting another query', async () => {
    const remote = await daemon(database => database.exec('CREATE TABLE items (i INTEGER)'), true);
    const requested = createDeferred<void>();
    const connected = createDeferred<void>();
    const { watchConnection } = remote;
    vi.spyOn(remote, 'watchConnection').mockImplementation(async (...args) => {
      requested.resolve();
      await connected.promise;
      return watchConnection(...args);
    });
    const { page, control, instance, targetKey } = await mountConsole({
      sql: '', showRail: true, holdSqliteConnection: true, remote,
      async seedSavedQueries(remote) {
        for (const [label, sql] of [['First report', 'SELECT 1'], ['Second report', 'SELECT 2']]) {
          const { ownerAccountId, rowId, revision } = SavedDatabaseQueryReadResultV1Schema.parse(
            await remote.invoke(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, { label, connectionRef, sql, parameters: [] }));
          await remote.invoke(SAVED_DATABASE_QUERY_VERIFY_ACTION_LOCAL_ID_V1, { ownerAccountId, rowId, revision });
        }
      },
    });
    const runAction = databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1);
    await page.press(await page.getByRole('button', { name: 'First reportVerified · revision 1' }));
    await settle();
    let run: Promise<void> | undefined;
    try {
      await act(async () => { run = control.press('Run'); await requested.promise; });
      expect(remote.invoked.filter(call => call.action === runAction)).toEqual([]);
      await page.press(await page.getByRole('button', { name: 'Second reportVerified · revision 1' }));
      await settle();
      expect(instance.console(targetKey).saved.get('saved')).toMatchObject({ label: 'Second report' });
    } finally {
      await act(async () => { connected.resolve(); await run; });
    }
    await settle();

    expect(instance.console(targetKey).execution.get('run').result).toBeUndefined();
    expect(control.presentation('Next page')).toBeUndefined();
    expect(remote.invoked.filter(call => call.action === runAction)).toEqual([]);

    await act(async () => control.press('Run'));
    await settle();
    expect(instance.console(targetKey).execution.get('run').result).toMatchObject({
      ok: true, results: [{ rows: [{ cells: [{ type: 'integer', value: '2' }] }] }],
    });
  });

  it.each([
    ['failed', 'database_engine_error', 'Console, Failed'],
    ['outcome_unknown', 'database_outcome_unknown',
      'Console, Workbench could not confirm the result, so check what changed in the database before trying again.'],
  ] as const)('marks Console in the rail while its %s write waits behind an open saved query', async (status, code, marked) => {
    const { page, remote, instance, targetKey } = await mountConsole({ sql: '', readRailPage: async () => ({ queries: [] }) });
    const sql = 'SELECT 1';
    const query = SavedDatabaseQueryReadResultV1Schema.parse(await remote.invoke(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, {
      label: 'Weekly report', connectionRef, sql, parameters: [],
    }));
    const console = instance.console(targetKey);
    const run = console.run();
    await act(async () => {
      await instance.navigate({ mode: 'console' });
      await console.setText('UPDATE items SET note = 1');
      console.setMode('write');
      await run.controller.prepare({ signal: run.signal! });
      await console.openSaved({ ...query, sql });
    });
    await settle();
    expect(await page.queryByRole('button', { name: marked })).toBeUndefined();

    await act(async () => run.controller.onSettled({ ok: true, result: { ok: false, status, code,
      cause: { source: 'engine', code: '23514', message: 'Check constraint failed' } } }));
    await settle();
    // The saved query's own failed read leaves the mark, and does not keep the write's failure back in the Console.
    await act(async () => {
      await run.controller.prepare({ signal: run.signal! });
      run.controller.onSettled({ ok: true, result: { ok: false, status: 'failed', code: 'database_engine_error',
        cause: { source: 'engine', code: '42703', message: 'Column missing' } } });
    });
    await settle();
    await page.press(await page.getByRole('button', { name: marked }));
    await settle();

    expect(await page.queryByRole('button', { name: marked })).toBeUndefined();
    expect(await page.getByRole('button', { name: 'Console' })).toBeTruthy();
    expect(console.execution.get('run').error).toMatchObject({ code, sentAsWrite: true });
  });

  it('leaves the open saved query when the person presses Console, and keeps its SQL as a draft', async () => {
    const { page, remote, instance, targetKey } = await mountConsole({ sql: '', readRailPage: async () => ({ queries: [] }) });
    const sql = 'SELECT 1';
    const query = SavedDatabaseQueryReadResultV1Schema.parse(await remote.invoke(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, {
      label: 'Weekly report', connectionRef, sql, parameters: [],
    }));
    const console = instance.console(targetKey);
    await act(async () => { await instance.navigate({ mode: 'console' }); await console.openSaved({ ...query, sql }); });
    await settle();
    expect(console.saved.get('saved')).toMatchObject({ rowId: query.rowId });

    await page.press(await page.getByRole('button', { name: 'Console' }));
    await settle();

    expect(console.saved.get('saved')).toBeNull();
    expect(console.text.get().sql).toBe(sql);
  });

  it('does not open the Console when a saved query answers after the Workbench closes', async () => {
    const onOpened = vi.fn();
    const { page, remote, instance, targetKey } = await mountConsole({ sql: '', showRail: true, onSavedQueryOpened: onOpened });
    const sql = 'SELECT 1';
    const query = SavedDatabaseQueryReadResultV1Schema.parse(await remote.invoke(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, {
      label: 'Weekly report', connectionRef, sql, parameters: [],
    }));
    const console = instance.console(targetKey);
    await act(async () => console.adoptSaved(query, sql));
    await settle();
    await act(async () => console.closeSaved());
    const answer = createDeferred<void>();
    const reading = createDeferred<void>();
    const { invoke } = remote;
    vi.spyOn(remote, 'invoke').mockImplementation(async (action, input, shared) => {
      const result = await invoke(action, input, shared);
      if (action === SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1) {
        reading.resolve();
        await answer.promise;
      }
      return result;
    });
    await page.press(await page.getByRole('button', { name: 'Weekly reportDraft · revision 1' }));
    await reading.promise;
    await act(async () => instance.close());
    await act(async () => answer.resolve());
    await settle();

    expect(onOpened).not.toHaveBeenCalled();
  });

  it('saves the Console statement as a draft, runs it as itself, verifies it, and drops trust on an edit', async () => {
    const { page, control, remote, instance, targetKey } = await mountConsole({
      sql: 'SELECT 42 AS value;',
      showRail: true,
      holdSqliteConnection: true,
    });
    await page.press(await page.getByRole('button', { name: 'Save query' }));
    await settle();
    expect(await page.getByText('Save this query')).toBeTruthy();
    await page.press(await page.getByRole('button', { name: 'Cancel' }));
    expect(await page.queryByText('Save this query')).toBeUndefined();
    expect(control.presentation('Run')?.disabled).toBe(false);
    await page.press(await page.getByRole('button', { name: 'Save query' }));
    await settle();
    await act(async () => typeInto('Name', 'Answer'));
    await settle();
    await act(async () => control.press('Save query'));
    await settle();
    const listReads = () => remote.invoked.filter(call => call.action === SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1).length;
    expect(listReads()).toBe(2); // Initial load and save.
    const save = remote.invoked.find((call) => call.action === 'queries/save');
    expect(save?.input).toMatchObject({
      label: 'Answer',
      connectionRef,
      sql: 'SELECT 42 AS value',
      parameters: [],
    });
    expect(save?.input).not.toHaveProperty('previous');
    // Back in the Console: the query names the page and says its trust on its exact revision.
    const consoleText = () => document.querySelector('[data-testid="saved-query-console"]')?.textContent;
    expect(await page.getByRole('button', { name: 'AnswerDraft · revision 1' })).toBeTruthy();
    expect(consoleText()).toContain('Draft · revision 1');
    expect(
      await page.queryByRole('button', { name: 'Save query' }),
    ).toBeUndefined();

    await act(async () => control.press('Run'));
    await settle();
    const run = remote.invoked
      .filter((call) => call.action.endsWith('statement/run'))
      .at(-1);
    expect(run?.input).toMatchObject({
      operation: 'statement.run',
      mode: 'read',
      savedQuery: { ownerAccountId: owner, revision: 1 },
      subscriptionId: expect.any(String),
    });
    expect(run?.input).not.toHaveProperty('statement');
    expect(
      instance.console(targetKey).execution.get('run').result,
    ).toMatchObject({ ok: true, provenance: { status: 'draft' } });

    await page.press(await page.getByRole('button', { name: 'More' }));
    await settle();
    await act(async () => control.press('Mark revision 1 Verified'));
    await settle();
    expect(listReads()).toBe(3);
    // The owner verified exactly this revision; the badge says it and the run provenance follows.
    expect(consoleText()).toContain('Verified · revision 1');
    expect(control.presentation('Mark revision 1 Verified')).toBeUndefined();

    await act(async () =>
      instance.console(targetKey).setText('SELECT 43 AS value'),
    );
    await settle();
    expect(await page.getByText('Edited, not saved')).toBeTruthy();
    expect(consoleText()).not.toContain('Verified · revision 1');
    expect(await page.getByRole('button', { name: 'Save query' })).toBeTruthy();
    expect(control.presentation('Mark revision 1 Verified')).toBeUndefined();
    await act(async () => control.press('Run'));
    await settle();
    expect(
      remote.invoked
        .filter((call) => call.action.endsWith('statement/run'))
        .at(-1)?.input,
    ).toMatchObject({ statement: { sql: 'SELECT 43 AS value' } });
    for (let click = 0; click < 3; click++) {
      const row = (await page.getAllByRole('button')).find(button => button.name?.startsWith('Answer'));
      expect(row).toBeDefined();
      await page.press(row!);
      await settle();
      await page.press(await page.getByRole('button', { name: 'More' }));
      await settle();
      await page.press(await page.getByRole('button', { name: 'New query' }));
      await settle();
    }
    expect(listReads()).toBe(3);

    // Delete takes the query out of the list and leaves its SQL in the Console as unsaved text.
    await page.press((await page.getAllByRole('button')).find(button => button.name?.startsWith('Answer'))!);
    await settle();
    await page.press(await page.getByRole('button', { name: 'More' }));
    await settle();
    await act(async () => control.press('Delete query'));
    await settle();
    expect(listReads()).toBe(4);
    expect((await page.getAllByRole('button')).some(button => button.name?.startsWith('Answer'))).toBe(false);
    expect(instance.console(targetKey).text.get().sql).toBe('SELECT 42 AS value');
    expect(consoleText()).not.toContain('Verified · revision 1');
  });

  it.each(['idle', 'pending'] as const)('keeps the rows but ends saved pagination after Delete with Next %s', async (state) => {
    const sql = 'SELECT i FROM items ORDER BY i';
    const { page, control, remote, instance, targetKey } = await mountConsole({
      sql: '', showRail: true, holdSqliteConnection: true,
      setupDatabase(database) {
        database.exec(`CREATE TABLE items (i INTEGER NOT NULL);
          WITH RECURSIVE numbers(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM numbers WHERE i < ${CONSOLE_RESULT_PAGE_ROWS * 3})
          INSERT INTO items SELECT i FROM numbers;`);
      },
      async seedSavedQueries(remote) {
        await remote.invoke(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, { label: 'Revenue', connectionRef, sql, parameters: [] });
      },
    });
    await page.press(await page.getByRole('button', { name: 'RevenueDraft · revision 1' }));
    await settle();
    await act(async () => control.press('Run'));
    await settle();
    expect(control.presentation('Next page')?.disabled).toBe(false);
    const console = instance.console(targetKey);
    const first = console.execution.get('run').result;
    expect(first).toMatchObject({ ok: true, results: [{ rows: expect.arrayContaining([{ cells: [{ type: 'integer', value: '1' }] }]) }] });

    const ready = createDeferred<void>();
    const deliver = createDeferred<void>();
    let pending: Promise<void> | undefined;
    if (state === 'pending') {
      const invoke = remote.invoke;
      const runAction = databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1);
      vi.spyOn(remote, 'invoke').mockImplementation(async (action, input, shared) => {
        const result = await invoke(action, input, shared);
        if (action === runAction) {
          ready.resolve();
          await deliver.promise;
          expect(result).toMatchObject({
            ok: true,
            results: [{
              rows: expect.arrayContaining([{ cells: [{ type: 'integer', value: String(CONSOLE_RESULT_PAGE_ROWS + 1) }] }]),
              completeness: { complete: false, continuation: { kind: 'rerun' } },
            }],
          });
        }
        return result;
      });
    }
    try {
      if (state === 'pending') {
        await act(async () => {
          pending = control.press('Next page');
          await ready.promise;
        });
      }
      await page.press(await page.getByRole('button', { name: 'More' }));
      await act(async () => control.press('Delete query'));
      await settle();
      expect(await page.queryByRole('button', { name: 'RevenueDraft · revision 1' })).toBeUndefined();
      expect(console.text.get().sql).toBe(sql);
      expect(console.execution.get('run').result).toBe(first);
      expect.soft(control.presentation('Next page')).toBeUndefined();
    } finally {
      await act(async () => {
        deliver.resolve();
        await pending;
      });
      vi.restoreAllMocks();
    }
    await settle();
    expect.soft(console.execution.get('run').running).toBe(false);
    expect.soft(console.execution.get('run').result).toBe(first);
    expect.soft(control.presentation('Next page')).toBeUndefined();
    await act(async () => control.press('Run'));
    await settle();
    expect(console.execution.get('run').result).not.toHaveProperty('provenance');
    expect(control.presentation('Next page')?.disabled).toBe(false);
  });

  it.each([['edit', true], ['view', false]] as const)('shows Verify and Deprecate to a %s grantee: %s', async (access, shown) => {
    const { page, control, instance, targetKey } = await mountConsole({ sql: '' });
    const shared = { ownerAccountId: 'someone-else', rowId: 'q:1', revision: 1, queryId: 'q', label: 'Team revenue', connectionRef,
      parameters: [], visibility: 'shared' as const, access, status: 'draft' as const, sql: 'SELECT 1', contentDigest: 'a'.repeat(64) };
    await act(async () => { await instance.console(targetKey).openSaved(shared); });
    await settle();
    await page.press(await page.getByRole('button', { name: 'More' }));
    await settle();
    expect(control.presentation('Mark revision 1 Verified') !== undefined).toBe(shown);
    expect(control.presentation('Deprecate revision 1') !== undefined).toBe(shown);
    // Share and Delete stay the owner's.
    expect(control.presentation('Delete query')).toBeUndefined();
    expect(await page.queryByRole('button', { name: 'Share for viewing…' })).toBeUndefined();
  });

  it('hides Verify and Deprecate for a verified revision the reader can only view', async () => {
    const createAnalyticsView = vi.fn(() => ({ artifactId: 'data-view', revision: { headerVersion: 1, bodyVersion: 1 } }));
    const openSurface = vi.fn<NonNullable<PluginUiTestkitHostHandlers['openSurface']>>();
    const { page, control, instance, targetKey } = await mountConsole({
      sql: '',
      createAnalyticsView,
      openSurface,
    });
    const shared = {
      ownerAccountId: 'someone-else',
      rowId: 'q:1',
      revision: 1,
      queryId: 'q',
      label: 'Team revenue',
      connectionRef,
      parameters: [],
      visibility: 'shared' as const, access: 'view' as const,
      status: 'verified' as const,
      sql: 'SELECT 1',
      contentDigest: 'a'.repeat(64),
    };
    await act(async () => {
      await instance.console(targetKey).openSaved(shared);
    });
    await settle();
    expect(await page.getByText('Verified · revision 1')).toBeTruthy();
    await page.press(await page.getByRole('button', { name: 'More' }));
    await settle();
    expect(control.presentation('Mark revision 1 Verified')).toBeUndefined();
    expect(control.presentation('Deprecate revision 1')).toBeUndefined();
    expect(
      await page.queryByRole('button', { name: 'Share for viewing…' }),
    ).toBeUndefined();
    await page.press(await page.getByRole('button', { name: 'Create Data View' }));
    await settle();
    await act(async () => control.press('Save Data View'));
    expect(createAnalyticsView).toHaveBeenCalledExactlyOnceWith({
      title: 'Team revenue', presentation: { kind: 'table' },
      source: { kind: 'database-query', savedQuery: { ownerAccountId: 'someone-else', rowId: 'q:1', revision: 1 } },
    });
    // The new View has no list of its own: saving it is the way to it.
    await vi.waitFor(() => expect(openSurface.mock.calls.map(([call]) => call)).toEqual([
      expect.objectContaining({ view: ANALYTICS_VIEW_DETAIL_SURFACE_V1, input: { artifactId: 'data-view' }, subPath: 'data-view' })]));
  });

  it.each([
    ['cut, for the query’s owner', 'owner', 'response_envelope', 'Only part of the results is shown. Narrow the query to see the rest.'],
    ['cut, for a reader of the query', 'view', 'response_envelope', 'Only part of the results is shown.'],
    ['continued on further pages', 'owner', 'page', 'More results are available from the source.'],
  ] as const)('says under the chart preview that its result was %s', async (_case, access, reason, sentence) => {
    const kit = await createPluginTestkit({ manifest: analyticsViews.manifest, module: analyticsViews });
    cleanups.push(() => kit.dispose());
    const unavailable = () => { throw new Error('Unexercised Actions service boundary'); };
    // The database behind the View is the boundary: it answers two days and says why there are no more.
    const execute = async () => ({ ok: true, operation: 'statement.run', results: [{
      columns: [{ name: 'day', nativeType: 'DATE', semanticType: 'temporal' }, { name: 'orders', nativeType: 'INTEGER', semanticType: 'integer' }],
      rows: [['2026-12-09', '4'], ['2026-12-10', '2']].map(([day, orders]) => ({ cells: [
        { type: 'temporal', nativeType: 'DATE', value: day }, { type: 'integer', value: orders },
      ] })),
      completeness: { complete: false, reason },
    }] });
    const { page, instance, targetKey } = await mountConsole({ sql: '', invokeAnalyticsView: (localId, input) =>
      kit.invokeAction(localId, input ?? null, { ...ownerCall, surface: 'ui', services: { actions: {
        execute: execute as ActionsService['execute'], observe: unavailable,
        executeAdmittedTargetedOperation: unavailable, observeAdmittedTargetedOperation: unavailable,
        executeWithExecutionOrigin: unavailable, executeAdmittedTargetedOperationWithExecutionOrigin: unavailable,
      } satisfies ActionsService } }).then(projectNativeJsonValueForTransport) });
    await act(async () => { await instance.console(targetKey).openSaved({
      ownerAccountId: access === 'owner' ? owner : 'someone-else', rowId: 'q:1', revision: 1, queryId: 'q', label: 'Daily orders', connectionRef,
      parameters: [], visibility: 'shared', access, status: 'verified', sql: 'SELECT 1', contentDigest: 'a'.repeat(64),
    }); });
    await settle();
    const press = async (name: string, role: 'button' | 'menuitemradio' = 'button') => {
      await page.press(await page.getByRole(role, { name }));
      await settle();
    };
    await press('More');
    await press('Create Data View');
    await press('Presentation: Table');
    await press('Chart', 'menuitemradio');
    await press('Read columns');
    await press('Period column');
    await press('day', 'menuitemradio');
    await press('Measure column');
    await press('orders', 'menuitemradio');
    await press('Preview');
    await vi.waitFor(() => expect(document.querySelector('[data-testid="workbench-saved-query-view-preview"]')).not.toBeNull());
    const sentences = ['Only part of the results is shown. Narrow the query to see the rest.', 'Only part of the results is shown.',
      'More results are available from the source.'];
    const shown = [];
    for (const text of sentences) if (await page.queryByText(text)) shown.push(text);
    expect(shown).toEqual([sentence]);
  });

  it('keeps a chart through a wide/phone/wide layout change, then saves, reopens and edits the View', { timeout: 15_000 }, async () => {
    vi.setSystemTime(new Date('2026-12-10T12:00:00.000Z'));
    cleanups.push(async () => { vi.useRealTimers(); });
    const sql = "SELECT day AS period, :period AS orders, :period * 2 AS total, :region AS description FROM report_days";
    const kit = await createPluginTestkit({ manifest: analyticsViews.manifest, module: analyticsViews });
    cleanups.push(() => kit.dispose());
    const artifactId = 'c55aa117-d21e-4d93-b7db-0171d8f6cd64';
    let revision = { headerVersion: 1, bodyVersion: 1 };
    let saved: { header: Record<string, unknown>; body: string } | undefined;
    const writes: unknown[] = [];
    const reads: ReturnType<typeof kit.invokeAction>[] = [];
    let readResponseGate: Promise<void> | undefined;
    let access: 'owner' | 'view' = 'owner';
    const readArtifact = () => ArtifactActionOutputSchemasV1['artifact.get'].parse({
      artifact: saved ? {
        ...saved, artifactId, revision, ownerAccountId: owner, access,
        publicAudience: 'none', seq: revision.bodyVersion, createdAt: 1, updatedAt: revision.bodyVersion,
      } : null,
    });
    async function invokeAnalyticsView(localId: string, input: JsonValue | undefined, remote: Awaited<ReturnType<typeof daemon>>, resourceId?: string) {
      const execute = async (action: string | { localId: string }, operand: unknown) => {
        if (typeof action === 'object') return remote.invoke(action.localId, operand, access === 'view' ? { accountId: 'viewer-account', access } : undefined);
        if (action === 'artifact.create') {
          writes.push(operand);
          saved = operand as typeof saved;
          return { artifactId, revision };
        }
        if (action === 'artifact.get') return readArtifact();
        if (action === 'artifact.update') {
          const update = ArtifactActionInputSchemasV1['artifact.update'].parse(operand);
          expect(update).toMatchObject({ artifactId, expectedRevision: revision });
          if (!('body' in update) || typeof update.body !== 'string') throw new Error('Expected the edited View definition');
          writes.push(update);
          saved = { header: update.header, body: update.body };
          revision = { headerVersion: revision.headerVersion + 1, bodyVersion: revision.bodyVersion + 1 };
          return { artifactId, revision };
        }
        throw new Error(`Unexpected fixture Action ${action}`);
      };
      const unavailable = () => { throw new Error('Unexercised Actions service boundary'); };
      const invocation = kit.invokeAction(localId, input ?? null, {
        ...ownerCall,
        ...(access === 'view' ? { requesterAccount: { accountId: 'viewer-account' } } : {}),
        surface: resourceId ? 'plugin' : 'ui',
        ...(resourceId ? { caller: {
          kind: 'plugin', pluginId: ANALYTICS_VIEWS_PLUGIN_ID, occurrenceId: 'test-occurrence',
          sourceCustody: { kind: 'development', registeredRootId: 'test-registration' },
          contribution: { id: resourceId, qualifiedId: `${ANALYTICS_VIEWS_PLUGIN_ID}/resources/${resourceId}` },
        } } : {}),
        services: { actions: {
          execute: execute as ActionsService['execute'], observe: unavailable,
          executeAdmittedTargetedOperation: unavailable, observeAdmittedTargetedOperation: unavailable,
          executeWithExecutionOrigin: unavailable, executeAdmittedTargetedOperationWithExecutionOrigin: unavailable,
        } satisfies ActionsService },
      });
      if (localId === ANALYTICS_VIEW_ACTION_IDS.read) reads.push(invocation);
      const responseGate = readResponseGate;
      readResponseGate = undefined;
      const result = await invocation;
      if (responseGate) await responseGate;
      return projectNativeJsonValueForTransport(result);
    }
    let setConsoleFolded: (folded: boolean) => void = () => { throw new Error('The Console layout is unavailable'); };
    const { page, control, remote, instance, targetKey } = await mountConsole({
      sql,
      invokeAnalyticsView,
      onFoldedLayout: setFolded => { setConsoleFolded = setFolded; },
      setupDatabase: database => database.exec("CREATE TABLE report_days(day DATE); INSERT INTO report_days VALUES ('2026-12-09'), ('2026-12-10');"),
    });
    const query = SavedDatabaseQueryReadResultV1Schema.parse(await remote.invoke('queries/save', {
      label: 'Daily orders', connectionRef, sql,
      parameters: [{ name: 'period', defaultValue: { type: 'integer', value: '7' } }, { name: 'region' }],
    }));
    await act(async () => { await instance.console(targetKey).openSaved({ ...query, sql }); });
    await settle();
    await page.press(await page.getByRole('button', { name: 'More' }));
    await settle();
    const consoleInputs = new Set(document.querySelectorAll('input, textarea'));
    await page.press(await page.getByRole('button', { name: 'Create Data View' }));
    await settle();

    expect(await page.getByText('Presentation')).toBeTruthy();
    expect.soft(control.presentation('Save Data View')?.disabled, 'a required value is untouched').toBe(true);
    await act(async () => typeInto('Value of period', '4', consoleInputs));
    await settle();
    expect.soft(control.presentation('Save Data View')?.disabled, 'editing a different slot leaves the required value unset').toBe(true);
    await act(async () => typeInto('Value of region', 'Unknown', consoleInputs));
    await settle();
    expect(control.presentation('Save Data View')?.disabled).toBe(false);
    expect(writes).toHaveLength(0);
    async function select(label: string, option: string) {
      await page.press(await page.getByRole('button', { name: label }));
      await settle();
      await page.press(await page.getByRole('menuitemradio', { name: option }));
      await settle();
    }
    async function readWhileBusy(name: string, count: number) {
      let release = () => {};
      readResponseGate = new Promise<void>(resolve => { release = resolve; });
      try {
        await act(async () => page.press(await page.getByRole('button', { name })));
        await vi.waitFor(() => expect(reads).toHaveLength(count));
        expect.soft((await page.getByRole('button', { name })).state?.busy, name).toBe(true);
      } finally {
        await act(async () => release());
      }
    }
    await select('Presentation: Table', 'Chart');
    await readWhileBusy('Read columns', 1);
    await expect(reads[0]).resolves.toMatchObject({
      result: { ok: true, operation: 'statement.run', results: [expect.objectContaining({
        columns: expect.arrayContaining(['period', 'orders', 'description'].map(name => expect.objectContaining({ name }))),
      })] },
    });
    await vi.waitFor(async () => expect(await page.queryByRole('button', { name: 'Period column' })).toBeDefined());
    await select('Period column', 'period');
    await select('Measure column', 'description');
    await page.press(await page.getByRole('button', { name: 'Preview' }));
    await vi.waitFor(() => expect(reads).toHaveLength(2));
    await expect(reads[1]).rejects.toMatchObject({
      code: 'analytics_view_invalid_source_result', details: { reason: 'measure_not_numeric' },
    });
    await settle();
    expect.soft(await page.queryByText('Choose a numeric Measure column.')).toBeDefined();
    expect(document.querySelector('[data-testid="workbench-saved-query-view-preview"]')).toBeNull();
    expect(writes).toHaveLength(0);
    await select('Measure column: description', 'orders');
    await select('Granularity: Day', 'Week');
    await page.press(await page.getByRole('button', { name: 'Preview' }));
    await vi.waitFor(() => expect(reads).toHaveLength(3));
    await expect(reads[2]).rejects.toMatchObject({
      code: 'analytics_view_invalid_source_result', details: { reason: 'period_start_unaligned' },
    });
    await settle();
    expect.soft(await page.queryByText('The Period column must contain one start time per selected hour, day, or week.')).toBeDefined();
    await select('Granularity: Week', 'Day');
    await readWhileBusy('Preview', 4);
    await expect(reads[3]).resolves.toMatchObject({
      chart: { rows: [expect.objectContaining({ partial: false }), expect.objectContaining({ partial: true })] },
    });
    const preview = await vi.waitFor(() => {
      const chart = document.querySelector<HTMLElement & {
        __reactLayoutHandler: (event: { nativeEvent: { layout: { x: number; y: number; width: number; height: number } } }) => void;
      }>('[data-testid="workbench-saved-query-view-preview"]');
      if (!chart) throw new Error('The saved query chart preview is missing');
      return chart;
    });
    await act(async () => preview.__reactLayoutHandler({ nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 150 } } }));
    expect(preview.querySelectorAll('[data-testid^="workbench-saved-query-view-preview-mark-dot-"]')).toHaveLength(1);
    expect(writes).toHaveLength(0);

    await act(async () => setConsoleFolded(true));
    await settle();
    expect(document.querySelector('[data-testid="phone-navigation-actions"]')).not.toBeNull();
    expect.soft(await page.queryByRole('button', { name: 'Presentation: Chart' }), 'phone layout keeps the chart draft').toBeDefined();
    await act(async () => setConsoleFolded(false));
    await settle();
    expect(document.querySelector('[data-testid="phone-navigation-actions"]')).toBeNull();
    expect.soft(await page.queryByRole('button', { name: 'Presentation: Chart' }), 'wide layout keeps the chart draft').toBeDefined();

    await act(async () => control.press('Save Data View'));
    expect(writes).toHaveLength(1);
    expect(openAnalyticsViewArtifact(readArtifact().artifact).presentation).toEqual({
      kind: 'chart', series: { periodColumn: 'period', measureColumn: 'orders', granularity: 'day' },
    });
    const read = remote.invoked.filter(call => call.action === databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1));
    expect(read).toHaveLength(4);
    for (const call of read) {
      expect(call.input).toMatchObject({ savedQuery: { ownerAccountId: owner, rowId: query.rowId, revision: query.revision } });
    }

    const widget = kit.registration('resources', ANALYTICS_VIEW_DOCUMENT_ID);
    if (!widget) throw new Error('The saved-view document is unavailable');
    const readBoardDocument = async () => JSON.parse(String(await widget.read(createTestResourceInvocationContext({ databaseEngines: computerOwnerEngines,
      context: { kind: 'surface', mountInstanceKey: 'board-orders-chart', launchInput: { artifactId } },
      readAction: async (ref, input) => ({ ok: true, result: await invokeAnalyticsView(ref.localId, input, remote, ANALYTICS_VIEW_DOCUMENT_ID) }),
    }))));
    expect((await readBoardDocument()).root.children).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'text', text: 'Source: Database query' }),
      expect.objectContaining({ kind: 'chart', label: 'orders', data: { kind: 'value', value: {
        rows: [
          { key: '2026-12-09T00:00:00.000Z', value: 4, partial: false },
          { key: '2026-12-10T00:00:00.000Z', value: 4, partial: true },
        ],
      } } }),
    ]));

    const detail = kit.registration('resources', ANALYTICS_VIEW_DETAIL_RESOURCE_ID);
    if (!detail) throw new Error('The saved-view detail is unavailable');
    const readDetail = async (mountInstanceKey: string) => {
      const text = String(await detail.read(createTestResourceInvocationContext({ databaseEngines: computerOwnerEngines,
        context: { kind: 'surface', mountInstanceKey, launchInput: { artifactId } },
        readAction: async (ref, input) => ({ ok: true, result: await invokeAnalyticsView(ref.localId, input, remote, ANALYTICS_VIEW_DETAIL_RESOURCE_ID) }),
      })));
      return { digest: `sha256:${computeSha256HexDigest(text)}`, contentType: 'application/json', bytes: new TextEncoder().encode(text) };
    };
    const viewControl = createPluginUiActionControlTestHost(async ({ action, input }) => {
      if (typeof action !== 'object' || action.pluginId !== ANALYTICS_VIEWS_PLUGIN_ID) {
        throw new Error('Expected a View Action');
      }
      return { ok: true, result: await invokeAnalyticsView(action.localId, input, remote) };
    });
    const mountSavedView = async (key: string, olderApp = false, expectChart = true) => {
      const openSurface = vi.fn<NonNullable<PluginUiTestkitHostHandlers['openSurface']>>(({ presentation }) => {
        // The closed request of an App from before 680e33e85c2 knows only `window`.
        if (olderApp && presentation !== undefined && presentation !== 'window') throw new PluginError({ code: 'invalid_payload' });
      });
      let pendingContent: ReturnType<typeof readDetail> | undefined;
      let readContent: Awaited<ReturnType<typeof readDetail>> | undefined;
      const admitContent = () => pendingContent ??= readDetail(key);
      const opened = await createPluginUiTestkit({
        identity: { instanceId: key, mountNonce: key },
        authorPlugin: { id: ANALYTICS_VIEWS_PLUGIN_ID, version: '0.0.0' },
        surface: renderSavedView,
        surfaceContext: createSurfaceContextFixture({
          mount: { kind: 'destination', destination: {
            pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_DETAIL_ID,
          }, container: 'appPage' },
          target: { kind: 'app' },
        }),
        launchInput: { artifactId },
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
        handlers: {
          readResource: async ({ fresh }) => {
            if (fresh) pendingContent = undefined;
            readContent = await admitContent();
            return readContent;
          },
          watchResource: async () => ({ digest: (await admitContent()).digest }),
          openSurface,
          publishCurrentUiContext: () => {},
        },
      });
      cleanups.push(() => opened.dispose());
      await vi.waitFor(async () => {
        expect(await opened.queryByRole('button', { name: expectChart ? 'Ask agent' : 'Retry' }), 'The saved View has loaded').toBeDefined();
      });
      if (!readContent) throw new Error('The saved View did not acquire its detail Resource');
      return { surface: opened, openSurface, payload: JSON.parse(new TextDecoder().decode(readContent.bytes)) };
    };

    const openChartEditor = async (view: Awaited<ReturnType<typeof mountSavedView>>, key: string, openerKeepsAWayBack = true) => {
      await view.surface.press(await view.surface.getByRole('button', { name: 'Edit chart' }));
      await vi.waitFor(() => expect(view.openSurface, 'Edit chart opens Database Workbench')
        .toHaveBeenCalledTimes(openerKeepsAWayBack ? 1 : 2));
      const launch = view.openSurface.mock.calls.at(-1)?.[0];
      expect(launch).toMatchObject({
        view: { pluginId: SAVED_DATABASE_QUERY_READ_ACTION_V1.pluginId, localId: 'saved-query-chart-editor' },
        input: { editChartArtifactId: artifactId },
      });
      expect(launch?.presentation).toBe(openerKeepsAWayBack ? 'temporary' : undefined);
      if (!launch || typeof launch.view === 'string') throw new Error('Expected the qualified chart editor destination');
      expect(plugin.manifest.contributes.ui?.views).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: launch.view.localId, container: 'appPage', target: { kind: 'app' } }),
      ]));
      await view.surface.dispose();
      const returnToView = vi.fn();
      const unsaved: boolean[] = [];
      const notices: unknown[] = [];
      const surface = await createPluginUiTestkit({
        identity: { instanceId: key, mountNonce: key },
        authorPlugin: { id: launch.view.pluginId, version: '0.0.0' },
        surface: renderPage,
        surfaceContext: createSurfaceContextFixture({
          mount: { kind: 'destination', destination: launch.view, container: 'appPage' },
          target: { kind: 'app' },
        }),
        launchInput: launch.input,
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
        handlers: {
          setUnsavedChanges: ({ isDirty }) => { unsaved.push(isDirty); },
          ...(openerKeepsAWayBack ? { pageBack: returnToView } : { openSurface: returnToView }),
          notify: notice => { notices.push(notice); },
          actionControl: viewControl.handler,
          executeAction: ({ action, input }) => {
            if (action === 'artifact.get') {
              expect(input).toEqual({ artifactId });
              return projectNativeJsonValueForTransport(readArtifact());
            }
            if (typeof action === 'object'
              && action.pluginId === SAVED_DATABASE_QUERY_READ_ACTION_V1.pluginId
              && action.localId === SAVED_DATABASE_QUERY_READ_ACTION_V1.localId) {
              return remote.invoke(action.localId, input).then(projectNativeJsonValueForTransport);
            }
            if (typeof action !== 'object' || action.pluginId !== ANALYTICS_VIEWS_PLUGIN_ID) {
              throw new Error('Expected a View Action');
            }
            return invokeAnalyticsView(action.localId, input, remote);
          },
        },
      });
      cleanups.push(() => surface.dispose());
      return { surface, returnToView, unsaved, notices };
    };

    const beforeEdit = await mountSavedView('cold-orders-view');
    expect(beforeEdit.payload.detail.chartSelection.measure).toBe('orders');
    // The owner once gave the Cloud access to this View.
    if (saved) saved = { ...saved, body: JSON.stringify({ ...JSON.parse(saved.body), hostedDataViewId: 'hosted-orders' }) };
    const { surface: editor, returnToView, unsaved, notices } = await openChartEditor(beforeEdit, 'edit-orders-chart');
    const mountedParameter = () => [...document.querySelectorAll<HTMLInputElement>('input[aria-label="Value of period"]')]
      .find(input => !consoleInputs.has(input));
    await vi.waitFor(() => {
      expect(mountedParameter()?.value,
        'The standalone editor should open with the saved View parameter').toBe('4');
    });
    await act(async () => typeInto('Value of period', '6', consoleInputs));
    await vi.waitFor(async () => expect(await editor.queryByRole('button', { name: 'Read columns' })).toBeDefined());
    await editor.press(await editor.getByRole('button', { name: 'Read columns' }));
    await vi.waitFor(async () => expect(await editor.queryByRole('button', { name: 'Measure column: orders' })).toBeDefined());
    await editor.press(await editor.getByRole('button', { name: 'Measure column: orders' }));
    await settle();
    await editor.press(await editor.getByRole('menuitemradio', { name: 'total' }));
    await settle();
    const previewReadCount = reads.length;
    await editor.press(await editor.getByRole('button', { name: 'Preview' }));
    await vi.waitFor(() => expect(reads).toHaveLength(previewReadCount + 1));
    await expect(reads[previewReadCount]).resolves.toMatchObject({
      chart: { rows: [
        expect.objectContaining({ value: 12, partial: false }),
        expect.objectContaining({ value: 12, partial: true }),
      ] },
    });
    await vi.waitFor(() => expect(viewControl.presentation('Save changes')?.disabled).toBe(false));
    expect(writes).toHaveLength(1);
    expect(unsaved.at(-1), 'Leaving now asks first').toBe(true);
    returnToView.mockImplementationOnce(() => { throw new PluginError({ code: 'unavailable' }); });
    await editor.press(await editor.getByRole('button', { name: 'Cancel' }));
    await vi.waitFor(() => expect(returnToView).toHaveBeenCalledOnce());
    await settle();
    expect(mountedParameter()?.value, 'A failed return keeps the edits').toBe('6');
    expect(unsaved.at(-1), 'Leaving asks again after a failed return').toBe(true);
    returnToView.mockClear();
    await act(async () => viewControl.press('Save changes'));
    await vi.waitFor(() => expect(writes).toHaveLength(2));
    expect(revision.bodyVersion).toBe(2);
    expect(saved && JSON.parse(saved.body)).toMatchObject({
      source: { kind: 'database-query', savedQuery: { ownerAccountId: owner, rowId: query.rowId, revision: query.revision } },
      presentation: { kind: 'chart', series: { periodColumn: 'period', measureColumn: 'total', granularity: 'day' } },
      parameters: [{ type: 'integer', value: '6' }, { type: 'text', value: 'Unknown' }],
    });

    await vi.waitFor(() => expect(returnToView).toHaveBeenCalledOnce());
    expect(unsaved.at(-1), 'Saved edits no longer hold the page').toBe(false);
    expect(JSON.stringify(notices)).toContain('Its Cloud schedules stop until access is given again');
    await editor.dispose();
    const reopened = await mountSavedView('reopened-orders-view', true);
    expect(reopened.payload).toMatchObject({
      detail: { chartSelection: { measure: 'total' } },
      document: { root: { children: expect.arrayContaining([expect.objectContaining({
        kind: 'chart', label: 'total', data: { kind: 'value', value: {
          rows: [
            { key: '2026-12-09T00:00:00.000Z', value: 12, partial: false },
            { key: '2026-12-10T00:00:00.000Z', value: 12, partial: true },
          ],
        } },
      })]) } },
    });
    const reopenedEditor = await openChartEditor(reopened, 'reopened-orders-chart', false);
    await vi.waitFor(() => {
      expect(mountedParameter()?.value,
        'The same View should reopen with the edited parameter').toBe('6');
    });
    await reopenedEditor.surface.press(await reopenedEditor.surface.getByRole('button', { name: 'Cancel' }));
    // An older App gives the page no way back, so it opens the View again.
    await vi.waitFor(() => expect(reopenedEditor.returnToView).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      view: { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_DETAIL_ID },
      input: { artifactId },
    })));
    expect(writes).toHaveLength(2);
    await reopenedEditor.surface.dispose();

    const externalDatabase = openSqliteDatabaseSync(remote.path);
    try {
      externalDatabase.exec('ALTER TABLE report_days RENAME COLUMN day TO renamed_day');
      const broken = await mountSavedView('broken-orders-view', false, false);
      const reason = 'The database refused the query. Check the saved query, its columns and what the saved login may read.';
      expect(broken.payload.failureCode).toBe('database_engine_error');
      expect(await broken.surface.queryByText(reason)).toBeDefined();
      const board = await readBoardDocument();
      expect(board.root.children).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: 'state', state: 'error', title: expect.objectContaining({ fallback: reason }) }),
        expect.objectContaining({ kind: 'action', label: expect.objectContaining({ fallback: 'Open Data View' }), input: { artifactId } }),
      ]));

      const correction = SavedDatabaseQueryReadResultV1Schema.parse(await remote.invoke('queries/save', {
        previous: { ownerAccountId: owner, rowId: query.rowId, revision: query.revision },
        label: query.label, connectionRef, parameters: [query.parameters[1], query.parameters[0]],
        sql: 'SELECT :region AS description, renamed_day AS repaired_period, :period * 3 AS repaired_total FROM report_days',
      }));
      expect(correction).toMatchObject({ queryId: query.queryId, revision: 2, status: 'draft' });
      const correctionRef = { ownerAccountId: owner, rowId: correction.rowId, revision: correction.revision };
      const draftEditor = await openChartEditor(broken, 'draft-repair-orders-chart');
      await vi.waitFor(() => expect(mountedParameter()?.value).toBe('6'));
      await draftEditor.surface.press(await draftEditor.surface.getByRole('button', { name: 'Read columns' }));
      await vi.waitFor(async () => expect(await draftEditor.surface.queryByText(reason),
        'An unverified correction keeps the broken pin and explains the failure').toBeDefined());
      expect(viewControl.presentation('Save changes')?.disabled).toBe(true);
      await draftEditor.surface.dispose();

      access = 'view';
      const readOnly = await mountSavedView('read-only-broken-orders-view', false, false);
      expect(await readOnly.surface.queryByText(reason)).toBeDefined();
      expect(await readOnly.surface.queryByRole('button', { name: 'Edit chart' })).toBeUndefined();
      expect((await readBoardDocument()).root.children).not.toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: 'action' }),
      ]));

      externalDatabase.exec('ALTER TABLE report_days RENAME COLUMN renamed_day TO day');
      await readOnly.surface.press(await readOnly.surface.getByRole('button', { name: 'Retry' }));
      await vi.waitFor(async () => expect(await readOnly.surface.queryByRole('button', { name: 'Refresh' })).toBeDefined());
      expect(await readOnly.surface.queryByText(reason)).toBeUndefined();
      await readOnly.surface.dispose();

      access = 'owner';
      externalDatabase.exec('ALTER TABLE report_days RENAME COLUMN day TO renamed_day');
      await expect(remote.invoke('queries/verify', correctionRef)).resolves.toMatchObject({ status: 'verified' });
      const pinned = await mountSavedView('verified-query-still-pinned', false, false);
      expect(pinned.payload.failureCode).toBe('database_engine_error');
      expect((await readBoardDocument()).root.children).toContainEqual(
        expect.objectContaining({ kind: 'state', state: 'error' }),
      );

      const repair = await openChartEditor(pinned, 'repair-orders-chart');
      await vi.waitFor(() => expect(mountedParameter()?.value).toBe('6'));
      await repair.surface.press(await repair.surface.getByRole('button', { name: 'Read columns' }));
      for (const [label, column] of [['Period column', 'repaired_period'], ['Measure column', 'repaired_total']]) {
        await vi.waitFor(async () => expect(await repair.surface.queryByRole('button', { name: label }),
          'The editor reads columns from the verified correction').toBeDefined());
        await repair.surface.press(await repair.surface.getByRole('button', { name: label }));
        await settle();
        await repair.surface.press(await repair.surface.getByRole('menuitemradio', { name: column }));
        await settle();
      }
      await repair.surface.press(await repair.surface.getByRole('button', { name: 'Preview' }));
      await vi.waitFor(() => expect(viewControl.presentation('Save changes')?.disabled).toBe(false));
      await act(async () => viewControl.press('Save changes'));
      await vi.waitFor(() => expect(repair.returnToView).toHaveBeenCalledOnce());
      expect(writes).toHaveLength(3);
      expect(saved && JSON.parse(saved.body)).toMatchObject({
        source: { kind: 'database-query', savedQuery: correctionRef },
        presentation: { kind: 'chart', series: { periodColumn: 'repaired_period', measureColumn: 'repaired_total' } },
        parameters: [{ type: 'text', value: 'Unknown' }, { type: 'integer', value: '6' }],
      });
      await repair.surface.dispose();

      const repaired = await mountSavedView('repaired-orders-view');
      const chart = expect.objectContaining({ kind: 'chart', label: 'repaired_total', data: {
        kind: 'value', value: { rows: [
          { key: '2026-12-09T00:00:00.000Z', value: 18, partial: false },
          { key: '2026-12-10T00:00:00.000Z', value: 18, partial: true },
        ] },
      } });
      expect(repaired.payload.document.root.children).toContainEqual(chart);
      expect((await readBoardDocument()).root.children).toContainEqual(chart);
    } finally { externalDatabase.close(); }
  });

  it.each([
    { name: 'refreshes a mounted shared PostgreSQL View and retries a refused refresh', table: false, onBoard: false },
    { name: 'reads a mounted PostgreSQL View detail with 401 filtered rows to the end', table: true, onBoard: false },
    { name: 'reads a mounted PostgreSQL View Board table with 401 filtered rows to the end', table: true, onBoard: true },
  ])('$name', async ({ table, onBoard }) => {
    vi.setSystemTime(new Date('2026-12-10T12:00:00Z'));
    cleanups.push(async () => { vi.useRealTimers(); postgres.connect.mockReset(); postgres.query.mockReset(); });
    const sql = table ? `SELECT n AS report_row, repeat('x', 3000) AS wide_text
      FROM generate_series(0, 403) AS rows(n)
      WHERE n >= $3::integer AND n < $3::integer + (($2::bigint - $1::bigint) / 1000)
      ORDER BY n` : 'SELECT day AS period, orders FROM report_days';
    let orders = 81;
    const filteredRows = Array.from({ length: 401 }, (_, index) => [String(index + 1), 'x'.repeat(3_000)]);
    postgres.query.mockImplementation(statement => table && statement.includes('generate_series') ? {
      fields: [{ name: 'report_row', dataTypeID: 23 }, { name: 'wide_text', dataTypeID: 25 }],
      rows: filteredRows, rowCount: filteredRows.length, command: 'SELECT',
    } : statement.includes('FROM report_days') ? {
      fields: [{ name: 'period', dataTypeID: 1082 }, { name: 'orders', dataTypeID: 23 }],
      rows: [['2026-12-09', String(orders)]], rowCount: 1, command: 'SELECT',
    } : { fields: [], rows: [], rowCount: null, command: statement });
    const statements = () => postgres.query.mock.calls.filter(([statement]) => statement.includes(sql));
    const remote = await daemon(undefined, false,
      process.env.HAPPIER_TEST_NATIVE_POSTGRES_URL ?? 'postgresql://reader:fixture@postgres.invalid/reporting');
    const integer = (value: string) => ({ type: 'integer', value } as const);
    const saved = SavedDatabaseQueryReadResultV1Schema.parse(await remote.invoke('queries/save', {
      label: 'Daily orders', connectionRef, sql,
      parameters: table ? [
        { name: 'from', defaultValue: integer('0') }, { name: 'to', defaultValue: integer('0') },
        { name: 'firstRow', defaultValue: integer('3') },
      ] : [],
    }));
    const savedQuery = { ownerAccountId: owner, rowId: saved.rowId, revision: saved.revision };
    const viewer = { accountId: 'viewer-account', access: 'view' } as const;
    const artifactId = 'c55aa117-d21e-4d93-b7db-0171d8f6cd64';
    const from = Date.UTC(2026, 11, 9);
    const range = { from, to: from + 401_000 };
    const parameters = [integer('0'), integer('0'), integer('1')];
    const launchInput: { readonly [key: string]: JsonValue } = table ? { artifactId, range, parameters } : { artifactId };
    const artifact = ArtifactActionOutputSchemasV1['artifact.get'].parse({
      artifact: {
        ...encodeAnalyticsViewArtifact({
          title: 'Daily orders', source: { kind: 'database-query', savedQuery },
          ...(table ? { parameters: [integer('0'), integer('0'), integer('2')] } : {}),
          presentation: table ? { kind: 'table' } : { kind: 'chart', series: { periodColumn: 'period', measureColumn: 'orders', granularity: 'day' } },
        }),
        artifactId, ownerAccountId: owner, revision: { headerVersion: 1, bodyVersion: 1 }, access: 'view',
        publicAudience: 'none', seq: 1, createdAt: 1, updatedAt: 1,
      },
    });
    const kit = await createPluginTestkit({ manifest: analyticsViews.manifest, module: analyticsViews });
    cleanups.push(() => kit.dispose());
    const pluginId = ANALYTICS_VIEWS_PLUGIN_ID;
    const resourceId = onBoard ? ANALYTICS_VIEW_DOCUMENT_ID : ANALYTICS_VIEW_DETAIL_RESOURCE_ID;
    const declarations = [ANALYTICS_VIEW_DETAIL_RESOURCE_ID, ANALYTICS_VIEW_DOCUMENT_ID].map(localId => {
      const runtime = kit.registration('resources', localId);
      const declaration = analyticsViews.manifest.contributes.resources?.find(resource => resource.id === localId);
      if (!runtime || !declaration) throw new Error(`Missing saved View resource: ${localId}`);
      return { localId, runtime, declaration: PluginDynamicResourceContributionV2Schema.parse(declaration) };
    });
    const source = { kind: 'archive', locator: 'analytics.tgz', trustPolicy: 'prompt', installPolicy: 'copy' } as const;
    const mountInstanceKey = 'shared-postgres-view';
    const operands: unknown[] = [];
    let artifactVersion = 1;
    const execute = async (action: string | { localId: string }, input: unknown) => {
      if (action === 'artifact.get') return { artifact: { ...artifact.artifact, revision: { headerVersion: 1, bodyVersion: artifactVersion } } };
      if (typeof action === 'object' && action.localId === databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1)) {
        operands.push(input);
        return remote.invoke(action.localId, input, viewer);
      }
      throw new Error('Unexpected View Action');
    };
    const unavailable = () => { throw new Error('Unused Actions transport'); };
    const resourceOwnerOptions = {
      registry: { resources: declarations.map(({ declaration }) => ({
        provenance: 'external', source: { kind: 'archive' }, sourceSpec: source, pluginId,
        pluginRootPath: '/fixture', manifestPath: '/fixture/plugin.json', daemonEntryPath: null,
        definition: { ...declaration, kindVersion: 1, type: declaration.kind },
      })) },
      generations: new Map(),
      dynamicOccurrenceIdsByPluginId: new Map([[pluginId, 'analytics-fixture']]),
      dynamicProducers: declarations.map(({ localId, runtime }) => ({ pluginId, localId, runtime })),
      accountContext: 'admitted' as const,
      bindDynamicResourceActions: ({ resourceId: callerResource, occurrenceId }: { resourceId: string; occurrenceId: string }):
        Pick<PluginDynamicResourceInvocationOptionsV1, 'readAction' | 'observeAction'> => ({
        async readAction(ref, input) {
          return { ok: true, result: projectNativeJsonValueForTransport(await kit.invokeAction(ref.localId, input ?? null, {
            ...ownerCall, requesterAccount: { accountId: viewer.accountId }, surface: 'ui',
            caller: {
              kind: 'plugin', pluginId, occurrenceId,
              contribution: { id: callerResource, qualifiedId: `${pluginId}/${callerResource}` },
              sourceCustody: { kind: 'managed', immutableGenerationId: occurrenceId, installSource: 'archive' },
            },
            services: { actions: {
              execute: execute as ActionsService['execute'], observe: unavailable,
              executeAdmittedTargetedOperation: unavailable, observeAdmittedTargetedOperation: unavailable,
              executeWithExecutionOrigin: unavailable, executeAdmittedTargetedOperationWithExecutionOrigin: unavailable,
            } },
          })) };
        },
        // Home's artifact/query change feed stays quiet when the external SQL data changes.
        async observeAction() { return { dispose() {} }; },
      }),
    };
    // Load the real CLI owner without pulling the CLI project into the plugin's test typecheck.
    const { createStablePluginResourcesOwner } = await vi.importActual<{
      createStablePluginResourcesOwner(options: typeof resourceOwnerOptions): Promise<{
        bindForResource(input: {
          pluginId: string;
          resourceId: string;
          requesterAccountId: string;
          signal: AbortSignal;
          isOccurrenceCurrent(): boolean;
          preferDemandedSnapshot: true;
          fresh?: true;
          context: PluginResourceContextV1;
        }): Promise<Pick<ResourcesService, 'read' | 'watch'>>;
        retirePlugin(pluginId: string): void;
      }>;
    }>('../../../../../../apps/cli/src/plugins/runtime/invocation/services/resources.js');
    const resourceOwner = await createStablePluginResourcesOwner(resourceOwnerOptions);
    cleanups.push(async () => resourceOwner.retirePlugin(pluginId));
    const bind = (signal: AbortSignal, localId: string, launchInput: JsonValue, fresh?: true) => resourceOwner.bindForResource({
      pluginId, resourceId: localId, requesterAccountId: viewer.accountId, signal, isOccurrenceCurrent: () => true,
      preferDemandedSnapshot: true,
      ...(fresh ? { fresh } : {}),
      context: { kind: 'surface', mountInstanceKey: localId === resourceId ? mountInstanceKey : 'shared-board-view', launchInput },
    });
    const watchReady = createDeferred<void>();
    const readBoard = defineUiSurface(function BoardWidget({ hostApi }) {
      const theme = usePluginTheme();
      const [root, setRoot] = useState<unknown>();
      const read = useCallback(async (input: JsonValue, signal: AbortSignal) => {
        const content = await hostApi.readResource({ pluginId, localId: ANALYTICS_VIEW_DOCUMENT_ID }, { input, signal });
        return JSON.parse(new TextDecoder().decode(content.bytes)).root as unknown;
      }, [hostApi]);
      useEffect(() => {
        const request = new AbortController();
        void read(launchInput, request.signal).then(result => { setRoot(result); watchReady.resolve(); }, watchReady.reject);
        return () => request.abort();
      }, [read]);
      return renderDeclarativeView(root, theme, { success: 'Success', warning: 'Warning', error: 'Error', incomplete: 'Incomplete' }, {
        read, more: 'More results are available from the source.', loadMore: 'Load more', failed: 'Couldn’t load more results.',
      });
    });
    let continuationInput: JsonValue | undefined;
    const databaseUnavailable = databaseEnglish['plugins.database.failure.database_target_unavailable'];
    const page = await createPluginUiTestkit({
      identity: { instanceId: mountInstanceKey, mountNonce: mountInstanceKey },
      authorPlugin: { id: pluginId, version: '0.0.0' },
      surface: onBoard ? readBoard : renderSavedView,
      surfaceContext: createSurfaceContextFixture({
        locale: 'en',
        translations: { 'happier.plugin-ui.resource.failure.database_target_unavailable': databaseUnavailable },
        mount: { kind: 'destination', destination: { pluginId, localId: ANALYTICS_VIEW_DETAIL_ID }, container: 'appPage' },
        target: { kind: 'app' },
      }),
      launchInput,
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
      handlers: {
        async readResource({ input, signal, fresh }) {
          if (typeof input === 'object' && input && 'page' in input) continuationInput = input;
          return (await bind(signal, resourceId, input ?? null, fresh)).read(resourceId);
        },
        async watchResource({ input, signal }) {
          try {
            const service = await bind(signal, resourceId, input ?? null);
            const watch = await service.watch(resourceId, () => {});
            cleanups.push(async () => watch.dispose());
            const { digest } = await service.read(resourceId);
            watchReady.resolve();
            return { digest };
          } catch (error) {
            watchReady.reject(error);
            throw error;
          }
        },
        publishCurrentUiContext() {},
      },
    });
    cleanups.push(() => page.dispose());
    await act(async () => { await watchReady.promise; });
    if (table) {
      const rowIds = () => [...document.querySelectorAll('[data-testid^="plugin-declarative-table-row-"]')]
        .map(row => Number(row.querySelector('[role="cell"]')?.textContent));
      await vi.waitFor(() => expect(rowIds()[0]).toBe(1));
      const first = rowIds();
      expect(first.length).toBeLessThan(filteredRows.length);
      expect(first).toEqual(filteredRows.slice(0, first.length).map(([id]) => Number(id)));
      expect(await page.queryByText('More results are available from the source.'),
        `Only ${first.length} of ${filteredRows.length} rows are mounted`).toBeTruthy();
      const expected = filteredRows.map(([id]) => Number(id));
      const offsets: number[] = [];
      const firstRow = document.querySelector('[data-testid="plugin-declarative-table-row-0"]');
      let shown = first;
      for (let more = await page.queryByRole('button', { name: 'Load more' }); more;
        more = await page.queryByRole('button', { name: 'Load more' })) {
        const before = shown.length;
        offsets.push(before);
        await page.press(more);
        await vi.waitFor(() => {
          shown = rowIds();
          expect(shown.length).toBeGreaterThan(before);
          expect(shown).toEqual(expected.slice(0, shown.length));
        });
        expect(document.querySelector('[data-testid="plugin-declarative-table-row-0"]')).toBe(firstRow);
      }
      expect(shown).toEqual(expected);
      expect(operands).toMatchObject([
        { savedQuery, range, parameters },
        ...offsets.map(offset => ({ savedQuery, range, parameters, demand: { window: { kind: 'rows', offset } } })),
      ]);
      expect(continuationInput).toMatchObject({ ...launchInput, page: { revision: { headerVersion: 1, bodyVersion: 1 } } });
      if (!continuationInput) throw new Error('Expected the mounted table to issue a continuation');
      artifactVersion = 2;
      const stale = await bind(new AbortController().signal, resourceId, continuationInput, true);
      await expect(stale.read(resourceId)).rejects.toMatchObject({ code: 'version_mismatch' });
      expect(operands).toHaveLength(offsets.length + 1);
      return;
    }
    const expectChart = async (value: number, time: string) => {
      expect(document.querySelector('[data-testid="plugin-declarative-chart"]')?.getAttribute('aria-label'))
        .toMatch(new RegExp(`\\b${value}\\b`));
      const observed = Date.parse(`2026-12-10T${time}:00Z`);
      expect(await page.queryByText(`as of ${formatHappierAsOfTime(observed, undefined, 'en')}`)).toBeTruthy();
    };
    await vi.waitFor(() => expectChart(81, '12:00'));
    const initialReads = statements().length;
    expect(initialReads).toBe(1);
    const ordinary = await bind(new AbortController().signal, resourceId, { artifactId });
    await ordinary.read(resourceId);
    expect(statements()).toHaveLength(initialReads);

    vi.setSystemTime(new Date('2026-12-10T12:05:00Z'));
    orders = 42;
    await page.press(await page.getByRole('button', { name: 'Refresh' }));
    await vi.waitFor(() => expectChart(42, '12:05'));
    expect(statements()).toHaveLength(initialReads + 1);

    postgres.connect.mockImplementationOnce(() => { throw Object.assign(new Error('Connection refused'), { code: 'ECONNREFUSED' }); });
    await page.press(await page.getByRole('button', { name: 'Refresh' }));
    const retry = await page.getByRole('button', { name: 'Retry' });
    expect(await page.queryByText('Daily orders')).toBeTruthy();
    expect(await page.queryByText(databaseUnavailable)).toBeTruthy();
    await expectChart(42, '12:05');

    vi.setSystemTime(new Date('2026-12-10T12:10:00Z'));
    orders = 63;
    await page.press(retry);
    await vi.waitFor(() => expectChart(63, '12:10'));
    expect(await page.queryByRole('button', { name: 'Retry' })).toBeFalsy();
    expect(statements()).toHaveLength(initialReads + 2);

    const cardResource = ANALYTICS_VIEW_DOCUMENT_ID;
    const board = new AbortController();
    cleanups.push(async () => { board.abort(); });
    const firstCard = await bind(board.signal, cardResource, { artifactId });
    const secondCard = await bind(board.signal, cardResource, { artifactId });
    const cardWatch = await firstCard.watch(cardResource, () => {});
    cleanups.push(async () => cardWatch.dispose());
    const [first, second] = await Promise.all([firstCard.read(cardResource), secondCard.read(cardResource)]);
    expect(first.digest).toBe(second.digest);
    expect(statements()).toHaveLength(initialReads + 3);
    orders = 77;
    const refreshedCard = await bind(board.signal, cardResource, { artifactId }, true);
    const freshDocument = await refreshedCard.read(cardResource);
    expect(freshDocument.digest).not.toBe(first.digest);
    expect((await secondCard.read(cardResource)).digest).toBe(freshDocument.digest);
    expect(statements()).toHaveLength(initialReads + 4);
  });

  it.each([
    { title: 'read-only', access: 'view', approval: false, edit: false },
    { title: 'editable', access: 'edit', approval: false, edit: true },
    { title: 'pending source approval', access: 'owner', approval: true, edit: false },
  ] as const)('opens a saved chart with $title', async ({ access, approval, edit }) => {
    const kit = await createPluginTestkit({ manifest: analyticsViews.manifest, module: analyticsViews });
    cleanups.push(() => kit.dispose());
    const artifactId = 'c55aa117-d21e-4d93-b7db-0171d8f6cd64';
    const artifact = ArtifactActionOutputSchemasV1['artifact.get'].parse({
      artifact: {
        ...encodeAnalyticsViewArtifact({
          title: 'Daily orders', source: { kind: 'database-query', savedQuery: { ownerAccountId: owner, rowId: 'orders', revision: 1 } },
          presentation: { kind: 'chart', series: { periodColumn: 'period', measureColumn: 'orders', granularity: 'day' } },
        }),
        artifactId, ownerAccountId: owner, revision: { headerVersion: 1, bodyVersion: 1 }, access,
        publicAudience: 'none', seq: 1, createdAt: 1, updatedAt: 1,
      },
    });
    let databaseAvailable = true;
    let viewAvailable = true;
    const execute: ActionsService['execute'] = (async (action: string | { localId: string }) => {
      if (action === 'artifact.get') return viewAvailable ? artifact : { artifact: null };
      if (typeof action === 'object' && action.localId === databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1)) {
        if (!databaseAvailable) throw new PluginError({ code: 'database_connection_unavailable' });
        return approval ? { kind: 'approval_request_created', artifactId: 'source-approval', actionId: 'action.invoke' }
          : { ok: true, operation: 'statement.run', results: [{
              columns: [
                { name: 'period', nativeType: 'DATE', semanticType: 'temporal' },
                { name: 'orders', nativeType: 'INTEGER', semanticType: 'integer' },
              ],
              rows: [{ cells: [
                { type: 'temporal', nativeType: 'DATE', value: '2026-12-09' },
                { type: 'integer', value: '4' },
              ] }],
              completeness: { complete: true },
          }] };
      }
      throw new Error('Unexpected Action in saved View read');
    }) as ActionsService['execute'];
    const unavailable = () => { throw new Error('Unexercised Actions service boundary'); };
    const resource = kit.registration('resources', ANALYTICS_VIEW_DETAIL_RESOURCE_ID);
    if (!resource) throw new Error('The saved-view detail is unavailable');
    const readResource = async () => {
      const bytes = new TextEncoder().encode(String(await resource.read(createTestResourceInvocationContext({
        context: { kind: 'surface', mountInstanceKey: 'saved-chart-access', launchInput: { artifactId } },
        readAction: async (ref, input) => ({ ok: true, result: projectNativeJsonValueForTransport(await kit.invokeAction(ref.localId, input ?? null, {
          ...ownerCall, requesterAccount: { accountId: access === 'owner' ? owner : 'another-account' }, surface: 'ui',
          services: { actions: { execute, observe: unavailable,
            executeAdmittedTargetedOperation: unavailable, observeAdmittedTargetedOperation: unavailable,
            executeWithExecutionOrigin: unavailable, executeAdmittedTargetedOperationWithExecutionOrigin: unavailable } },
        })) }),
      }))));
      return { digest: `sha256:${computeSha256HexDigest(bytes)}`, contentType: 'application/json', bytes };
    };
    const firstDigest = createDeferred<string>();
    const readFromHost = vi.fn(async () => {
      const result = await readResource();
      firstDigest.resolve(result.digest);
      return result;
    });
    const watched = vi.fn(async () => ({ digest: await firstDigest.promise }));
    const openPage = (mountId: string) => createPluginUiTestkit({
      identity: { instanceId: mountId, mountNonce: mountId },
      authorPlugin: { id: ANALYTICS_VIEWS_PLUGIN_ID, version: '0.0.0' },
      surface: renderSavedView,
      surfaceContext: createSurfaceContextFixture({
        mount: { kind: 'destination', destination: {
          pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_DETAIL_ID,
        }, container: 'appPage' },
        target: { kind: 'app' },
      }),
      launchInput: { artifactId },
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
      handlers: {
        readResource: readFromHost,
        watchResource: watched,
        publishCurrentUiContext: () => {},
      },
    });
    const page = await openPage('saved-chart-access');
    cleanups.push(() => page.dispose());
    await vi.waitFor(async () => expect(await page.queryByText(approval ? 'Waiting for approval' : 'Daily orders')).toBeTruthy());
    expect(Boolean(await page.queryByRole('button', { name: 'Edit chart' }))).toBe(edit);
    if (edit) {
      await vi.waitFor(() => expect(watched).toHaveBeenCalled());
      await act(async () => { await watched.mock.results[0]?.value; });
      const ref = { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_DETAIL_RESOURCE_ID };
      databaseAvailable = false;
      const beforeOutage = readFromHost.mock.calls.length;
      await act(async () => {
        await page.press(await page.getByRole('button', { name: 'Refresh' }));
        await vi.waitFor(() => expect(readFromHost.mock.calls.length).toBeGreaterThan(beforeOutage));
        await expect(readFromHost.mock.results.at(-1)?.value).rejects.toMatchObject({ code: 'database_connection_unavailable' });
      });
      expect(document.body.textContent).toContain('Plugin content may be out of date');
      expect(await page.queryByText('Daily orders')).toBeTruthy();
      expect(document.body.textContent).toContain('as of ');

      const reopened = await openPage('saved-chart-reopened-during-outage');
      try {
        await vi.waitFor(async () => expect(await reopened.queryByText('Couldn’t open this Data View')).toBeTruthy());
        expect(await reopened.queryByText('Daily orders')).toBeFalsy();
      } finally {
        await reopened.dispose();
      }

      viewAvailable = false;
      const beforeRemoval = readFromHost.mock.calls.length;
      await act(async () => {
        page.invalidateResource(ref, `sha256:${'2'.repeat(64)}`);
        await vi.waitFor(() => expect(readFromHost.mock.calls.length).toBeGreaterThan(beforeRemoval));
        await expect(readFromHost.mock.results.at(-1)?.value).rejects.toMatchObject({ code: 'analytics_view_not_found' });
      });
      await vi.waitFor(async () => expect(await page.queryByText('Couldn’t open this Data View')).toBeTruthy());
      expect(await page.queryByText('Daily orders')).toBeFalsy();
      expect(document.body.textContent).not.toContain('as of ');
    }
  });

  it('reads the addressed Data View and its dates after a browser reload dropped the launch input', async () => {
    const reads: unknown[] = [];
    const bytes = new TextEncoder().encode(JSON.stringify({
      document: { version: 1, root: { kind: 'text', text: 'Orders by status' } },
      detail: { sourceKind: 'database-query', dimensions: [] },
    }));
    const digest = `sha256:${computeSha256HexDigest(bytes)}`;
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'reloaded-view', mountNonce: 'reloaded-view' },
      authorPlugin: { id: ANALYTICS_VIEWS_PLUGIN_ID, version: '0.0.0' },
      surface: renderSavedView,
      surfaceContext: createSurfaceContextFixture({
        mount: { kind: 'destination', destination: {
          pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_DETAIL_ID,
        }, container: 'appPage' },
        target: { kind: 'app' },
      }),
      subPath: 'data-view/1000/2000',
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
      handlers: {
        readResource: async request => {
          reads.push(request.input);
          return { digest, contentType: 'application/json', bytes };
        },
        watchResource: async request => {
          reads.push(request.input);
          return { digest };
        },
        publishCurrentUiContext: () => {},
      },
    });
    cleanups.push(() => page.dispose());
    await vi.waitFor(async () => expect(await page.queryByText('Orders by status')).toBeDefined());
    expect(reads.length).toBeGreaterThan(0);
    for (const input of reads) expect(input).toEqual({ artifactId: 'data-view', range: { from: 1000, to: 2000 } });
  });

  it('cancels the pending Team page when a query share closes and shows a later page failure', async () => {
    const calls: { cursor: string | null | undefined; signal: AbortSignal }[] = [];
    const answer = createDeferred<void>();
    let fail = false;
    const { page, control } = await mountConsole({
      sql: 'SELECT 7 AS week',
      readTeamPage: async request => {
        const { cursor } = TeamsListInputV1Schema.parse(request.input);
        calls.push({ cursor, signal: request.signal });
        if (calls.length === 1) return { items: [], nextCursor: null };
        if (!cursor) return { items: [], nextCursor: 'later-teams' };
        if (!fail) await answer.promise;
        throw new PluginError({ code: 'offline' });
      },
    });
    try {
      await page.press(await page.getByRole('button', { name: 'Save query' }));
      await settle();
      await act(async () => typeInto('Name', 'Weekly'));
      await act(async () => control.press('Save query'));
      await settle();

      const share = async () => {
        await page.press(await page.getByRole('button', { name: 'More' }));
        await page.press(await page.getByRole('button', { name: 'Share for viewing…' }));
        await settle();
      };
      await share();
      const last = calls.at(-1);
      expect(last?.cursor).toBe('later-teams');
      expect(last?.signal.aborted).toBe(false);
      await page.press(await page.getByRole('button', { name: 'Cancel' }));
      await settle();
      expect(last?.signal.aborted).toBe(true);
      answer.resolve();

      fail = true;
      await share();
      expect(await page.getByText('Your Teams could not be read.')).toBeTruthy();
      expect(await page.queryByText('You are not in a Team yet.')).toBeUndefined();
      expect(await page.getByRole('button', { name: 'Cancel' })).toBeTruthy();
      expect(calls.map(call => call.cursor)).toEqual([
        undefined, undefined, 'later-teams', undefined, 'later-teams',
      ]);
    } finally { answer.resolve(); }
  });

  it.each([2, 20])('takes back a share from an older revision while the newest of %s is open', async revisionCount => {
    const sharingReads: string[] = [];
    const { page, control, remote, instance, targetKey } = await mountConsole({
      sql: '', sharingReads, teams: [{ id: 'team-analytics', name: 'Analytics' }],
    });
    let previous: { ownerAccountId: string; rowId: string; revision: number } | undefined;
    for (let revision = 1; revision <= revisionCount; revision++) {
      const saved = SavedDatabaseQueryReadResultV1Schema.parse(
        await remote.invoke(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, {
          label: 'Weekly', connectionRef, sql: `SELECT ${revision} AS week`, parameters: [],
          ...(previous ? { previous } : {}),
        }),
      );
      previous = { ownerAccountId: saved.ownerAccountId, rowId: saved.rowId, revision: saved.revision };
      if (revision === 1) {
        await remote.invoke(SAVED_DATABASE_QUERY_SHARE_ACTION_LOCAL_ID_V1, {
          query: previous, audience: { kind: 'team', teamId: 'team-analytics' },
        });
      }
    }
    const newest = SavedDatabaseQueryReadResultV1Schema.parse(
      await remote.invoke(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, previous),
    );
    expect(newest).toMatchObject({ revision: revisionCount, status: 'draft', visibility: 'private' });
    expect(remote.grants).toHaveLength(1);
    expect(remote.grants[0]?.rowId).not.toBe(newest.rowId);
    await act(async () => {
      await instance.console(targetKey).openSaved({ ...newest, sql: `SELECT ${revisionCount} AS week` });
    });
    await settle();

    sharingReads.length = 0;
    const historyReadsBefore = remote.invoked.filter(call => call.action === SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1).length;
    await page.press(await page.getByRole('button', { name: 'More' }));
    await settle();
    expect(control.presentation('Stop sharing with all Teams'), `Sharing reads on open: ${sharingReads.join(', ')}`).toBeDefined();
    expect(await page.queryByText('Only you')).toBeUndefined();
    expect(sharingReads).toEqual([]);
    expect(remote.invoked.filter(call => call.action === SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1)).toHaveLength(historyReadsBefore);
    await act(async () => control.press('Stop sharing with all Teams'));
    await settle();

    expect(remote.grants).toEqual([]);
  });

  it('takes back a query shared from the open Console and shows Only you without a reload', async () => {
    const { page, control, remote } = await mountConsole({ sql: 'SELECT 7 AS week', teams: [{ id: 'team-analytics', name: 'Analytics' }] });
    await page.press(await page.getByRole('button', { name: 'Save query' }));
    await settle();
    await act(async () => typeInto('Name', 'Weekly'));
    await act(async () => control.press('Save query'));
    await settle();

    await page.press(await page.getByRole('button', { name: 'More' }));
    await settle();
    expect(control.presentation('Stop sharing with all Teams')).toBeDefined();
    await page.press(await page.getByRole('button', { name: 'Share for viewing…' }));
    await settle();
    await page.press(await page.getByRole('button', { name: 'Team' }));
    await page.press(await page.getByRole('menuitemradio', { name: 'Analytics' }));
    await act(async () => control.press('Share for viewing'));
    await settle();

    expect(remote.grants).toMatchObject([{ grant: { principal: { kind: 'team', teamId: 'team-analytics' } } }]);

    await page.press(await page.getByRole('button', { name: 'More' }));
    await settle();
    expect(control.presentation('Stop sharing with all Teams')).toBeDefined();
    await act(async () => control.press('Stop sharing with all Teams'));
    await settle();

    expect(remote.grants).toEqual([]);
    await page.press(await page.getByRole('button', { name: 'More' }));
    await settle();
    await page.press(await page.getByRole('button', { name: 'Save query' }));
    await settle();
    expect(await page.getByRole('button', { name: 'Who can use it: Only you' })).toBeTruthy();
  });

  it('shows the existing Team audience and retains its grant when renaming a saved query', async () => {
    const { page, control, remote } = await mountConsole({
      sql: 'SELECT 7 AS week',
      teams: [{ id: 'team-analytics', name: 'Analytics' }, { id: 'team-finance', name: 'Finance' }],
      readTeamPage: async (request, page) => TeamsListInputV1Schema.parse(request.input).cursor
        ? page : { items: [], nextCursor: 'later-teams' },
    });
    await page.press(await page.getByRole('button', { name: 'Save query' }));
    await settle();
    await act(async () => typeInto('Name', 'Weekly'));
    await settle();
    await page.press(
      await page.getByRole('button', { name: 'Who can use it: Only you' }),
    );
    await settle();
    await act(async () => page.press(await page.getByRole('menuitemradio', { name: 'Analytics, view only' })));
    await settle();
    expect(
      await page.getByText('People in Analytics get view access to this SQL. They can run it using their own access to the database.'),
    ).toBeTruthy();
    await act(async () => control.press('Save query'));
    await settle();
    expect(await page.queryByText('Saved. Now share it for viewing.')).toBeUndefined();
    expect(remote.grants).toEqual([
      {
        rowId: expect.stringMatching(/:1$/u),
        grant: expect.objectContaining({
          principal: { kind: 'team', teamId: 'team-analytics' },
          accessLevel: 'view',
        }),
      },
    ]);

    await page.press(await page.getByRole('button', { name: 'More' }));
    await page.press(await page.getByRole('button', { name: 'Save query' }));
    await settle();
    expect(await page.queryByRole('button', { name: 'Who can use it: Shared with Analytics' })).toBeTruthy();
    await act(async () => typeInto('Name', 'Weekly renamed'));
    await act(async () => control.press('Save query'));
    await settle();

    expect(remote.grants).toHaveLength(1);
    const savedRow = await remote.queryRows.get(remote.grants[0]!.rowId);
    expect(savedRow?.value.body).toMatchObject({ label: 'Weekly renamed', revision: 1 });

    remote.failNextGrant();
    await page.press(await page.getByRole('button', { name: 'More' }));
    await page.press(await page.getByRole('button', { name: 'Save query' }));
    await settle();
    await page.press(await page.getByRole('button', { name: 'Who can use it: Shared with Analytics' }));
    await act(async () => page.press(await page.getByRole('menuitemradio', { name: 'Finance, view only' })));
    await settle();
    await act(async () => control.press('Save query'));
    await settle();
    expect(await page.getByText('Saved. Now share it for viewing.')).toBeTruthy();
    expect(remote.grants).toHaveLength(1);
    await act(async () => control.press('Share for viewing'));
    await settle();
    expect(remote.grants.map(({ rowId, grant }) => ({ rowId, principal: grant.principal }))).toEqual([
      { rowId: savedRow?.rowId, principal: { kind: 'team', teamId: 'team-analytics' } },
      { rowId: savedRow?.rowId, principal: { kind: 'team', teamId: 'team-finance' } },
    ]);
  });

  it('keeps the saved revision and offers the share again when the Team share fails', async () => {
    const { page, control, remote } = await mountConsole({
      sql: 'SELECT 7 AS week',
      teams: [{ id: 'team-analytics', name: 'Analytics' }],
    });
    remote.failNextGrant();
    await page.press(await page.getByRole('button', { name: 'Save query' }));
    await settle();
    await act(async () => typeInto('Name', 'Weekly'));
    await settle();
    await page.press(
      await page.getByRole('button', { name: 'Who can use it: Only you' }),
    );
    await settle();
    await act(async () => page.press(await page.getByRole('menuitemradio', { name: 'Analytics, view only' })));
    await settle();
    expect(
      await page.getByText('People in Analytics get view access to this SQL. They can run it using their own access to the database.'),
    ).toBeTruthy();
    await act(async () => control.press('Save query'));
    await settle();
    expect(
      await page.getByText('Saved. Now share it for viewing.'),
    ).toBeTruthy();
    await act(async () => control.press('Share for viewing'));
    await settle();
    expect(remote.grants).toEqual([
      {
        rowId: expect.stringMatching(/:1$/u),
        grant: expect.objectContaining({
          principal: { kind: 'team', teamId: 'team-analytics' },
          accessLevel: 'view',
        }),
      },
    ]);
  });
});

describe('saved queries in the Databases catalogue', () => {
  it('commits the pending saved query list once while its first page is in flight', async () => {
    let finishPage!: (page: JsonValue) => void;
    const pendingPage = new Promise<JsonValue>((resolve) => { finishPage = resolve; });
    const commits: string[] = [];
    let active = true;
    const executeAction = vi.fn(() => pendingPage);
    function List() {
      const { status } = useSavedQueryList();
      return (
        <Profiler id="saved-query-list" onRender={() => commits.push(status)}>
          <span>{status}</span>
        </Profiler>
      );
    }

    const surface = defineUiSurface(List);
    const surfaceContext = createSurfaceContextFixture({ mount: { kind: 'destination', destination: {
        pluginId: 'happier.database', localId: WORKBENCH_PAGE_VIEW_ID }, container: 'appPage' }, target: { kind: 'app' } });
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'pending-saved-query-list', mountNonce: 'pending-saved-query-list' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: context => surface({ ...context, activity: { active } }),
      surfaceContext,
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
      handlers: { executeAction },
    });
    cleanups.push(() => page.dispose());
    await settle(1);
    expect(await page.getByText('loading')).toBeTruthy();
    expect(commits).toEqual(['loading']);

    await act(async () => { finishPage({ queries: [] }); });
    expect(await page.getByText('ready')).toBeTruthy();
    expect(commits).toEqual(['loading', 'ready']);
    for (const shown of [false, true, false, true, false, true]) {
      active = shown;
      await act(async () => page.updateSurface(surfaceContext));
      await settle(1);
    }
    expect(executeAction).toHaveBeenCalledTimes(1);
  });

  it('reads a list that failed while the computer was away again when the computer comes back', async () => {
    let away = true;
    const executeAction = vi.fn(async () => {
      if (away) throw new PluginError({ code: 'database_target_unavailable' });
      return { queries: [] };
    });
    const surface = defineUiSurface(() => <span>{useSavedQueryList().status}</span>);
    const mount = (machineExecutionReady: boolean) => ({ ...createSurfaceContextFixture({ mount: { kind: 'destination', destination: {
      pluginId: 'happier.database', localId: WORKBENCH_PAGE_VIEW_ID }, container: 'appPage' }, target: { kind: 'app' } }), machineExecutionReady });
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'returning-saved-query-list', mountNonce: 'returning-saved-query-list' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: context => surface(context),
      surfaceContext: mount(false),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
      handlers: { executeAction },
    });
    cleanups.push(() => page.dispose());
    await settle();
    expect(await page.getByText('unavailable')).toBeTruthy();
    away = false;
    await act(async () => page.updateSurface(mount(true)));
    await settle();
    expect(await page.getByText('ready')).toBeTruthy();
  });

  it.each([false, true])('lets the rail advance using only its connection’s saved-query pages (focus moved: %s)', async (moveFocus) => {
    const calls: unknown[] = [];
    let finishPage!: () => void;
    const pending = new Promise<void>(resolve => { finishPage = resolve; });
    const query = {
      ownerAccountId: owner, rowId: 'owner-query:1', queryId: 'owner-query', revision: 1,
      label: 'Matching query', connectionRef, visibility: 'private', status: 'draft', access: 'owner',
      parameters: [], contentDigest: 'a'.repeat(64),
    };
    const { page, consoleReads } = await mountConsole({ sql: '', readRailPage: async (input): Promise<JsonValue> => {
      calls.push(input);
      const { cursor } = input;
      if (cursor === undefined) return { queries: [], nextCursor: 'second' };
      await pending;
      return { queries: [query] };
    } });
    expect.soft(consoleReads()).toBe(0);
    const current = [...document.querySelectorAll('[role="button"][aria-current="page"]')];
    expect.soft(current.map(row => row.getAttribute('aria-label') ?? row.textContent)).toContain('Console');
    expect(calls).toEqual([{ connectionRef }]);
    expect(await page.queryByText('Other connection')).toBeUndefined();
    const more = [...document.querySelectorAll<HTMLElement>('[role="button"]')]
      .find(button => button.textContent === 'More saved queries')!;
    const consoleRow = current.find(row => (row.getAttribute('aria-label') ?? row.textContent) === 'Console');
    const outside = document.body.appendChild(document.createElement('button'));
    try {
      await act(async () => {
        more.focus();
        more.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
        more.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
        // jsdom does not synthesize the browser's Enter activation on a native button.
        if (more instanceof HTMLButtonElement) more.click();
      });
      await settle();
      expect(calls).toEqual([{ connectionRef }, { connectionRef, cursor: 'second' }]);
      expect(document.activeElement).toBe(more);
      if (moveFocus) outside.focus();
      await act(async () => finishPage());
      await settle();
      expect(await page.getByRole('button', { name: 'Matching queryDraft · revision 1' })).toBeTruthy();
      expect(await page.queryByRole('button', { name: 'More saved queries' })).toBeUndefined();
      expect(document.activeElement).toBe(moveFocus ? outside : consoleRow);
    } finally {
      outside.remove();
    }
  });

  it('offers an earlier Verified revision after a newer Draft and opens its exact Console destination', async () => {
    const remote = await daemon();
    const first = await remote.invoke('queries/save', { label: 'MRR by month', connectionRef, sql: 'SELECT 1', parameters: [] }) as
      { ownerAccountId: string; rowId: string; revision: number };
    await remote.invoke('queries/verify', { ownerAccountId: first.ownerAccountId, rowId: first.rowId, revision: first.revision });
    await remote.invoke('queries/save', { label: 'MRR by month', connectionRef, sql: 'SELECT 2', parameters: [],
      previous: { ownerAccountId: first.ownerAccountId, rowId: first.rowId, revision: first.revision } });
    const opened: { subPath?: string }[] = [];
    const teamPages: Array<string | undefined> = [];
    let teamPage: 'mixed' | 'waiting' | 'recovered' | 'empty' = 'waiting';
    let teamConnectionReads = 0;
    let active = true;
    const recovery = createDeferred();
    const collections = new Set<{ collectionId: string; notify: () => void }>();
    let queryWatchCount = 0;
    const dataClient: PluginUiDataClient = {
      ...completePresentationPluginUiDataClient({
        collection() { throw new Error('Unexpected collection client'); },
        async openCollectionQuery() { throw new Error('Unexpected collection query'); },
      }),
      async watchAccountData(selection, notify, options) {
        if (selection.kind !== 'collection' || options?.signal?.aborted) return { dispose() {} };
        const observer = { collectionId: selection.collectionId, notify };
        const dispose = () => { collections.delete(observer); };
        collections.add(observer);
        if (observer.collectionId === SAVED_DATABASE_QUERY_COLLECTION_ID_V1) queryWatchCount++;
        options?.signal?.addEventListener('abort', dispose, { once: true });
        return { dispose };
      },
    };
    const teamQuery = (queryId: string, label: string) => SavedDatabaseQueryReadResultV1Schema.parse({
      ownerAccountId: teamConnection.ownerAccountId, rowId: `${queryId}:1`, revision: 1,
      queryId, label, connectionRef: teamConnection, visibility: 'shared', status: 'verified', access: 'view',
      parameters: [], contentDigest: 'a'.repeat(64),
    });
    const connectionLookups: unknown[] = [];
    const teamDirectoryInputs: JsonValue[] = [];
    const surfaceContext = createSurfaceContextFixture({ mount: { kind: 'destination', destination: {
      pluginId: 'happier.database', localId: WORKBENCH_PAGE_VIEW_ID }, container: 'appPage' }, target: { kind: 'app' } });
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'saved-query-catalogue', mountNonce: 'saved-query-catalogue' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: context => {
        const entry = renderPage({ ...context, activity: { active } });
        if (!isValidElement<{ dataClient?: PluginUiDataClient }>(entry)) throw new Error('Expected the mounted surface provider');
        return cloneElement(entry, { dataClient });
      },
      surfaceContext,
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
      handlers: {
        executeAction: async (request): Promise<JsonValue> => {
          if (request.action === TEAM_LIST_ACTION_ID_V1) {
            const input = TeamsListInputV1Schema.parse(request.input);
            teamDirectoryInputs.push(input);
            if (!input.cursor) return { items: [], nextCursor: 'later-teams' };
            return TeamsPageV1Schema.parse({
              items: [{ ...catalogueTeam, description: null, logo: null, archivedAt: null, recovery: null, viewerRole: 'member',
                counts: null, policy: { v: 1, sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed',
                  defaultSessionHistoryAccess: 'from_membership', admissionMode: 'invite_only', authenticationPolicy: null,
                  authenticationPolicyStatus: 'available' }, capabilities: { ...NO_TEAM_CAPABILITIES_V1, viewTeam: true },
                admission: { historyChoice: { admin: 'choice', member: 'choice', guest: 'hidden' } } }],
              nextCursor: null,
            });
          }
          const action = typeof request.action === 'string' ? request.action : request.action.localId;
          if (action === databaseActionLocalIdV1(DATABASE_TARGETS_LIST_ACTION_ID_V1)) {
            const scope = (request.input as { scope?: { kind?: string; connectionId?: string; teamId?: string } }).scope;
            if (scope?.kind === 'connection') {
              connectionLookups.push(scope);
              if (scope.connectionId === teamConnection.connectionId) return projectNativeJsonValueForTransport({
                targets: [{ ...connectionDescriptor(), label: 'Team billing', target: { kind: 'connection', ...teamConnection } }],
                completeness: { complete: true },
              });
            }
            if (scope?.kind === 'catalog' && !scope.teamId) return {
              targets: [], completeness: { complete: false, reason: 'page' }, nextCursor: 'later-connections',
            };
          }
          if (action === databaseActionLocalIdV1(DATABASE_TARGETS_LIST_ACTION_ID_V1) &&
              (request.input as { scope?: { teamId?: string } }).scope?.teamId === catalogueTeam.id) {
            teamConnectionReads++;
            return projectNativeJsonValueForTransport({
              targets: [{ ...connectionDescriptor(), label: 'Team billing', target: { kind: 'connection', ...teamConnection } }],
              completeness: { complete: true },
            });
          }
          if (action === SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1 &&
              (request.input as { teamId?: string }).teamId === catalogueTeam.id) {
            const { cursor } = request.input as { cursor?: string };
            teamPages.push(cursor);
            if (cursor === 'finance-next') return { queries: [teamQuery('team-query', 'Team revenue')] };
            switch (teamPage) {
              case 'mixed': return { queries: [teamQuery('readable-query', 'Readable sibling')], nextCursor: 'finance-next', unavailable: true };
              case 'waiting': return { queries: [], unavailable: true };
              case 'recovered':
                await recovery.promise;
                return { queries: [teamQuery('readable-query', 'Readable sibling'), teamQuery('recovered-query', 'Recovered query')] };
              case 'empty': return { queries: [] };
            }
          }
          return remote.invoke(action, request.input);
        },
        openSurface: ({ subPath }) => { opened.push({ subPath }); },
        deviceState: () => ({ status: 'ready', value: null }), notify: () => {}, setUnsavedChanges: async () => {},
      },
    });
    cleanups.push(() => page.dispose());
    await settle();
    expect(await page.getByText('Saved queries')).toBeTruthy();
    expect(collections.size).toBe(0);
    // The pinned query can open even when its connection is on a different Connections page.
    const row = Array.from(document.querySelectorAll<HTMLElement>('[role="button"], button'))
      .filter(button => button.textContent?.startsWith('MRR by month'));
    expect(row.map(button => button.textContent)).toEqual([
      expect.stringContaining('Draft · revision 2'), expect.stringContaining('Verified · revision 1'),
    ]);
    expect(connectionLookups).toEqual([]);
    await act(async () => row.find(button => button.textContent?.includes('Verified'))?.click());
    await settle();
    expect(connectionLookups).toEqual([{ kind: 'connection', ...connectionRef }]);
    const decoded = decodeWorkbenchSubPath(opened.at(-1)?.subPath?.replace(/^~run-on\/[^/]+\/[^/]+\/[^/]+\//u, ''));
    expect(decoded).toMatchObject({ target: { kind: 'connection', ...connectionRef }, place: { mode: 'console' },
      savedQuery: { ownerAccountId: owner, rowId: first.rowId, revision: 1 } });
    const filter = document.querySelector<HTMLElement>('[aria-haspopup="menu"]');
    expect(filter?.textContent).toContain('Yours');
    await act(async () => filter?.click());
    const finance = await page.getByRole('menuitemradio', { name: 'Finance' });
    expect(teamDirectoryInputs).toEqual([
      { v: 1, scope: 'member', archived: 'active' },
      { v: 1, scope: 'member', archived: 'active', cursor: 'later-teams' },
    ]);
    await act(async () => page.press(finance));
    await settle();
    expect(teamPages).toEqual([undefined]);
    expect(await page.queryByText('Nothing shared with this Team yet')).toBeUndefined();
    expect(await page.queryByText('Readable sibling')).toBeUndefined();

    teamPage = 'mixed';
    await act(async () => page.press(await page.getByRole('button', { name: 'Try again' })));
    await settle();
    expect(teamPages).toEqual([undefined, undefined]);
    expect(await page.queryByText('Team revenue')).toBeUndefined();
    expect(await page.getByText('Readable sibling')).toBeTruthy();
    expect.soft(await page.queryByRole('button', { name: 'Try again' })).toBeTruthy();
    await page.press(await page.getByRole('button', { name: 'More saved queries' }));
    await settle();
    expect(teamPages).toEqual([undefined, undefined, 'finance-next']);
    expect(await page.getByText('Team revenue')).toBeTruthy();
    expect(await page.getByText('Readable sibling')).toBeTruthy();
    expect.soft(await page.queryByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(document.body.textContent).not.toContain('Its connection is not available to you');
    const shared = await page.getByRole('button', { name: 'Team revenueTeam billingVerified · revision 1' });
    await act(async () => page.press(shared));
    await settle();
    // Team billing is already loaded on the current Connections page: opening its saved query performs 0 extra target lookups.
    expect(connectionLookups).toEqual([{ kind: 'connection', ...connectionRef }]);
    const sharedTarget = decodeWorkbenchSubPath(opened.at(-1)?.subPath?.replace(/^~run-on\/[^/]+\/[^/]+\/[^/]+\//u, ''));
    expect(sharedTarget).toMatchObject({ target: { kind: 'connection', ...teamConnection },
      savedQuery: { ownerAccountId: teamConnection.ownerAccountId, revision: 1 } });

    teamPage = 'recovered';
    const connectionReadsBeforePush = teamConnectionReads;
    const queryObservers = [...collections].filter(observer => observer.collectionId === SAVED_DATABASE_QUERY_COLLECTION_ID_V1);
    expect.soft(queryWatchCount).toBe(1);
    expect.soft(queryObservers).toHaveLength(1);
    await act(async () => { for (const { notify } of queryObservers) notify(); });
    expect.soft(teamPages).toEqual([undefined, undefined, 'finance-next', undefined]);
    expect(await page.getByText('Readable sibling')).toBeTruthy();
    expect(await page.getByText('Team revenue')).toBeTruthy();
    expect(await page.queryByText('Recovered query')).toBeUndefined();

    await act(async () => recovery.resolve());
    expect(await page.getByText('Recovered query')).toBeTruthy();
    expect(await page.queryByText('Team revenue')).toBeUndefined();
    expect(await page.queryByRole('button', { name: 'Try again' })).toBeUndefined();
    expect(teamPages).toEqual([undefined, undefined, 'finance-next', undefined]);
    expect(teamConnectionReads).toBe(connectionReadsBeforePush);
    expect(queryWatchCount).toBe(1);
    expect(connectionLookups).toEqual([{ kind: 'connection', ...connectionRef }]);

    active = false;
    await act(async () => page.updateSurface(surfaceContext));
    expect(collections.size).toBe(0);
    expect(teamPages).toEqual([undefined, undefined, 'finance-next', undefined]);

    teamPage = 'empty';
    active = true;
    await act(async () => page.updateSurface(surfaceContext));
    await settle();
    expect(await page.getByText('Nothing shared with this Team yet')).toBeTruthy();
    expect(await page.queryByRole('button', { name: 'Try again' })).toBeUndefined();
    expect(teamPages).toEqual([undefined, undefined, 'finance-next', undefined, undefined]);
    expect(queryWatchCount).toBe(2);

    await act(async () => document.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.click());
    await act(async () => page.press(await page.getByRole('menuitemradio', { name: 'Yours' })));
    expect(collections.size).toBe(0);
  });

  it('does not read catalogue targets, teams, or saved queries while the surface is hidden, then loads once on reveal', async () => {
    const remote = await daemon();
    await remote.invoke('queries/save', { label: 'Active users', connectionRef, sql: 'SELECT 1', parameters: [] });
    let active = false;
    const calls: string[] = [];
    const surfaceContext = createSurfaceContextFixture({ mount: { kind: 'destination', destination: {
      pluginId: 'happier.database', localId: WORKBENCH_PAGE_VIEW_ID }, container: 'appPage' }, target: { kind: 'app' } });
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'saved-query-catalogue-hidden', mountNonce: 'saved-query-catalogue-hidden' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: defineUiSurface(context => renderPage({ ...context, activity: { active } })),
      surfaceContext,
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
      handlers: {
        executeAction: async (request): Promise<JsonValue> => {
          const action = typeof request.action === 'string' ? request.action : request.action.localId;
          calls.push(action);
          if (request.action === TEAM_LIST_ACTION_ID_V1) {
            return { items: [], nextCursor: null };
          }
          if (action === databaseActionLocalIdV1(DATABASE_TARGETS_LIST_ACTION_ID_V1)) {
            return { targets: [], completeness: { complete: true } };
          }
          return remote.invoke(action, request.input);
        },
        deviceState: () => ({ status: 'ready', value: null }), notify: () => {}, setUnsavedChanges: async () => {},
      },
    });
    cleanups.push(() => page.dispose());
    await settle();
    expect(calls).toEqual([]);

    active = true;
    await act(async () => { await page.updateSurface(surfaceContext); });
    await settle();
    expect(calls.filter(c => c === databaseActionLocalIdV1(DATABASE_TARGETS_LIST_ACTION_ID_V1))).toHaveLength(1);
    expect(calls.filter(c => c === TEAM_LIST_ACTION_ID_V1)).toHaveLength(1);
    expect(calls.filter(c => c === SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1)).toHaveLength(1);
    expect(await page.getByText('Active users')).toBeTruthy();
    const firstReveal = [...calls];
    for (const shown of [false, true, false, true]) {
      active = shown;
      await act(async () => page.updateSurface(surfaceContext));
      await settle();
    }
    expect(calls).toEqual(firstReveal);
  });
});
