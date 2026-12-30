// @vitest-environment jsdom

import { once } from 'node:events';
import { createServer, Socket } from 'node:net';
import { act, cloneElement, type ReactElement, type ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import { DATABASE_CONNECTION_RESOURCE_ID_V1, DATABASE_TARGETS_CONNECT_ACTION_ID_V1, DATABASE_TARGETS_LIST_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { databaseActionLocalIdV1 } from '@happier-dev/plugin-sdk/actions';
import { computeSha256HexDigest, isPluginError, PluginError, type DatabaseEnginesServiceV1, type PluginEphemeralSharedScope, type PluginReference, type PluginServices } from '@happier-dev/plugin-sdk';
import { DatabaseDescribeInputV1Schema, DatabaseDescriptorV1Schema, DatabaseOperationInputV1Schema, DatabaseOperationResultV1Schema, type DatabaseOperationResultV1 } from '@happier-dev/plugin-sdk/database';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import type { PluginDynamicResourceInvocationOptionsV1, PluginDynamicResourceRuntime, ResourcesService } from '@happier-dev/plugin-sdk/resources';
import { createPluginTestkit, createPluginUiActionControlTestHost, createPluginUiTestkit, createSurfaceContextFixture,
  createTestResourceInvocationContext, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { Button } from '@happier-dev/plugin-ui';
import { PluginUiHostPresentationScope } from '@happier-dev/plugin-ui/advanced';
import { projectHappierUiEnvironment } from '@happier-dev/plugin-ui/environment';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { contributedActionFailureResult } from '../../../../../../apps/cli/src/plugins/runtime/invocation/actions/contributedActionFailure';
import { createWorkbenchAccountCollectionFixture, resolveWorkbenchAccountCollectionFixture } from '../../accountCollections.testkit.js';
import { databaseConnections } from '../../connectionRecords.js';
import { createMemoryDaemonStorageFixture } from '../../daemonStorage.testkit.js';
import { computerOwnerEngines } from '../../computerFiles.testkit.js';
import { plugin } from '../../manifest.js';
import { builtinDatabaseCapabilities } from '../../capabilities.js';
import { renderSurface as databasesPanel } from './DatabasesPanel.js';
import { renderSurface as databaseRail } from './DatabaseRailTab.js';
import { WORKBENCH_PAGE_VIEW_ID } from './views.js';
import { renderSurface as workbenchPage } from './WorkbenchPage.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const chosenMachine = { machineId: 'machine', installationId: 'installation' };
const person = { requesterAccount: { accountId: 'person' }, chosenMachine, agentCaller: false, authority: 'present_user' } as const;
const scope = { kind: 'worktree', accountId: 'person', installationId: chosenMachine.installationId, projectKey: 'project',
  workspace: { serverId: 'server', machineId: chosenMachine.machineId, workspaceId: 'workspace', rootPath: '/project' } } as const;
const authorPlugin = { id: plugin.manifest.id, version: plugin.manifest.version };
const surfaceContext = createSurfaceContextFixture({
  mount: { kind: 'destination', destination: { pluginId: authorPlugin.id, localId: WORKBENCH_PAGE_VIEW_ID }, container: 'appPage' },
  target: { kind: 'app' }, accountScope: { serverId: 'server', accountId: 'person' },
});
const sql = 'SELECT 73142 AS connect_once_result';
const address = 'postgresql://fixture:synthetic@db.test/postgres';
const transportRefusalReason = 'The selected computer could not open a database connection.';

function postgresFixture(extension: { installed: boolean }, queryOnly: boolean): DatabaseEnginesServiceV1 {
  const basis = { bindingKey: 'fixture', databaseIdentity: 'postgres', selectionKey: 'statements' };
  return {
    list: () => [{ id: 'fixture', engineId: 'postgresql', scheme: 'postgresql',
      capabilities: queryOnly ? [{ operation: 'statement.run', available: true }] : builtinDatabaseCapabilities('postgresql') }],
    async open(engine, { connectionString, access }) {
      if (connectionString !== address) throw new Error('The database did not receive its address');
      let hadExtension = false;
      let closed = false;
      return {
        engine,
        async close() { closed = true; },
        async execute(input) {
          if (closed) return { ok: false, status: 'failed', code: 'database_connection_unavailable' };
          const observation = { v: 1, observedAtMs: 1, engineId: 'postgresql', scope: { database: 'postgres' },
            intervalBasis: basis } as const;
          switch (input.operation) {
            case 'stats.enable':
              if (access !== 'write') throw new Error('The database refused a write on a read connection');
              extension.installed = true;
              return { ok: true, operation: input.operation, status: 'enabled' };
            case 'stats.read':
              if (input.request.group === 'statements') {
                hadExtension ||= extension.installed;
                return { ok: true, operation: input.operation,
                  observation: hadExtension
                    ? { ...observation, group: 'statements', status: 'available', coverage: { status: 'complete' }, completeness: { complete: true }, data: [
                      { key: 'find-by-number', database: 'postgres', calls: '12', totalTimeMs: 2000, rows: '12',
                        nativeTimeUnit: 'milliseconds', shape: 'SELECT * FROM public.invoices WHERE number = ?' },
                    ] }
                    : { ...observation, group: 'statements', status: 'unavailable', reason: 'extension_missing' } };
              }
              if (input.request.group === 'indexAdvice' && input.request.selection.statementKey === 'find-by-number') {
                return { ok: true, operation: input.operation,
                  observation: { ...observation, group: 'indexAdvice', status: 'unavailable', reason: 'hypopg_missing' } };
              }
              return { ok: true, operation: input.operation,
                observation: { ...observation, group: input.request.group, status: 'unavailable', reason: 'unsupported_group' } };
            case 'schemas.list': return { ok: true, operation: input.operation, schemas: [], completeness: { complete: true } };
            case 'relations.list': return { ok: true, operation: input.operation, relations: [], completeness: { complete: true } };
            case 'statement.run':
              if (input.mode !== 'read' || input.statement.sql.trim() !== sql) throw new Error('Unexpected Console command');
              return { ok: true, operation: input.operation, results: [{
                columns: [{ name: 'connect_once_result', nativeType: 'int4', semanticType: 'integer' }],
                rows: [{ cells: [{ type: 'integer', value: '73142' }] }], command: 'SELECT', durationMs: 1,
                completeness: { complete: true },
              }] };
            default: throw new Error('Unexpected database operation');
          }
        },
      };
    },
  };
}

function sharedScope(): PluginEphemeralSharedScope {
  const values = new Map<string, { value: unknown; dispose(): void; references: number }>();
  return {
    acquire<T>(key: string, create: () => { value: T; dispose(): void }) {
      const owned = values.get(key) ?? { ...create(), references: 0 };
      values.set(key, owned);
      owned.references++;
      return { value: owned.value as T, release() {
        if (--owned.references !== 0) return;
        values.delete(key);
        owned.dispose();
      } };
    },
  };
}

const refusalCanary = 'private-connect-once-fixture';
const unreachableDatabaseCopy = {
  code: 'database_target_unavailable',
  title: 'The database isn’t answering',
  reason: 'Check that it’s running and reachable, then try again.',
};
const databaseRefusals = {
  'wrong login': { code: 'database_connection_refused', nativeCode: '28P01',
    title: 'Connect this database again',
    reason: 'The database refused the connection, so check the connection’s login and database name before trying again.' },
  'stopped server': { ...unreachableDatabaseCopy, nativeCode: 'ECONNREFUSED' },
  'unknown host': { ...unreachableDatabaseCopy, nativeCode: 'ENOTFOUND' },
  'timed out': { ...unreachableDatabaseCopy, nativeCode: 'ETIMEDOUT' },
  'host unreachable': { ...unreachableDatabaseCopy, nativeCode: 'EHOSTUNREACH' },
  'network unreachable': { ...unreachableDatabaseCopy, nativeCode: 'ENETUNREACH' },
} as const;

async function startRefusingDatabase(refusal: keyof typeof databaseRefusals) {
  if (refusal === 'host unreachable' || refusal === 'network unreachable') {
    // At the OS socket boundary, report errors that depend on the machine's network routes.
    const host = `${refusalCanary}.invalid`;
    const nativeCode = databaseRefusals[refusal].nativeCode;
    const connect = Socket.prototype.connect;
    const socket = vi.spyOn(Socket.prototype, 'connect').mockImplementation(function (this: Socket, ...args: unknown[]) {
      if (args[1] !== host) return Reflect.apply(connect, this, args);
      process.nextTick(() => this.destroy(Object.assign(new Error(`connect ${nativeCode} ${host}:5432`), {
        code: nativeCode, syscall: 'connect', address: host, port: 5432,
      })));
      return this;
    });
    return { address: `postgresql://fixture:${refusalCanary}@${host}/postgres`, dispose: async () => { socket.mockRestore(); } };
  }
  if (refusal === 'unknown host') {
    // The reserved .invalid hostname fails in the actual driver's DNS lookup.
    return { address: `postgresql://fixture:${refusalCanary}@${refusalCanary}.invalid/postgres` };
  }
  if (refusal === 'timed out') {
    // mysql2 owns the connect deadline. A TCP peer that never sends its greeting exercises its native timeout.
    const sockets = new Set<import('node:net').Socket>();
    const server = createServer(socket => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const bound = server.address();
    if (!bound || typeof bound === 'string') throw new Error('Expected a TCP listener');
    return {
      address: `mysql://fixture:${refusalCanary}@127.0.0.1:${bound.port}/fixture?connectTimeout=50`,
      async dispose() {
        for (const socket of sockets) socket.destroy();
        server.close();
        await once(server, 'close');
      },
    };
  }
  // A real pg.Client reads the PostgreSQL ErrorResponse. Include a private
  // value in the server's text to catch leaks through the Action or logger.
  const body = Buffer.from(`SFATAL\0C28P01\0Mrejected ${refusalCanary}\0\0`);
  const packet = Buffer.alloc(body.length + 5);
  packet[0] = 0x45;
  packet.writeInt32BE(body.length + 4, 1);
  body.copy(packet, 5);
  const server = createServer(socket => socket.once('data', () => socket.end(packet)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const bound = server.address();
  if (!bound || typeof bound === 'string') throw new Error('Expected a TCP listener');
  if (refusal === 'stopped server') {
    server.close();
    await once(server, 'close');
  }
  return {
    address: `postgresql://fixture:${refusalCanary}@127.0.0.1:${bound.port}/postgres`,
    async dispose() {
      if (!server.listening) return;
      server.close();
      await once(server, 'close');
    },
  };
}

it.each([
  { mode: 'query only', container: 'servicesPanel', initialMachine: 'ready' },
  { mode: 'already enabled', container: 'servicesPanel', initialMachine: 'ready' },
  { mode: 'enabled from Insights', container: 'rightSidebarTab', initialMachine: 'pending' },
  { mode: 'already enabled', container: 'rightSidebarTab', initialMachine: 'unavailable' },
  { mode: 'enabled externally', container: 'servicesPanel', initialMachine: 'ready' },
  { mode: 'wrong login', container: 'servicesPanel', initialMachine: 'ready' },
  { mode: 'stopped server', container: 'servicesPanel', initialMachine: 'ready' },
  { mode: 'unknown host', container: 'servicesPanel', initialMachine: 'ready' },
  { mode: 'timed out', container: 'servicesPanel', initialMachine: 'ready' },
  { mode: 'host unreachable', container: 'servicesPanel', initialMachine: 'ready' },
  { mode: 'network unreachable', container: 'servicesPanel', initialMachine: 'ready' },
] as const)(
  'keeps Connect once from $container with Machine initially $initialMachine and statistics $mode', async ({ mode, container, initialMachine }) => {
    const extension = { installed: mode === 'already enabled' };
    const queryOnly = mode === 'query only';
    const refusal = queryOnly || mode === 'already enabled' || mode === 'enabled from Insights' || mode === 'enabled externally'
      ? undefined : mode;
    const databaseEngines = refusal ? computerOwnerEngines : postgresFixture(extension, queryOnly);
    type Producer = Awaited<ReturnType<NonNullable<PluginDynamicResourceRuntime['createProducer']>>>;
    const subscriptions = new Map<string, Producer>();
    const retired: Promise<void>[] = [];
    let disclosed = false;
    let endpoint: Awaited<ReturnType<typeof startRefusingDatabase>> | undefined;
    const inspectOutput = (...values: unknown[]) => {
      const serialized = JSON.stringify(values);
      disclosed ||= serialized.includes(address) || serialized.includes(refusalCanary)
        || (endpoint !== undefined && serialized.includes(new URL(endpoint.address).host));
    };
    const logger: PluginServices['logger'] = { debug: inspectOutput, info: inspectOutput, warn: inspectOutput,
      error: inspectOutput, diagnostic: inspectOutput };
    const refuseSecret = async (): Promise<never> => { throw new Error('Connect once does not use Saved Secrets'); };
    const savedSecretRef = 'secret_ref:connection-test';
    const { collection } = createWorkbenchAccountCollectionFixture({ definition: databaseConnections, pluginId: authorPlugin.id });
    const account: PluginAccountStorageScope = {
      get kv(): never { throw new Error('The saved connection belongs in its Collection'); },
      collection: declared => resolveWorkbenchAccountCollectionFixture(declared, databaseConnections, collection),
    };
    let enteredCredential = false;
    const secrets: PluginServices['secrets'] = {
      readSavedSecret: async ref => enteredCredential && ref === savedSecretRef ? address : refuseSecret(),
      saveShared: refuseSecret, status: refuseSecret,
      get: refuseSecret, set: refuseSecret, delete: refuseSecret };
    const resourceServices = createTestResourceInvocationContext().resources;
    const resources: ResourcesService = {
      ...resourceServices,
      async invokeDemand({ subscriptionId, input }, options) {
        const producer = subscriptions.get(subscriptionId);
        if (!producer?.invoke) throw new PluginError({ code: 'plugin_resource_demand_unavailable' });
        return await producer.invoke(input, { signal: options?.signal ?? new AbortController().signal });
      },
      async notifyDemands({ input }) {
        await Promise.all([...subscriptions.values()].map(producer => producer.notify?.(input)));
      },
    };
    const daemon = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: {
      databaseEngines, resources, logger, storage: { ...createMemoryDaemonStorageFixture().storage, account }, secrets,
    } });
    const adapterScope = sharedScope();
    const adapter = () => createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: adapterScope });
    let credentialHandoffs = 0;
    let actionFailure = '';
    let actionNativeFailure: string | null | undefined;
    const results: DatabaseOperationResultV1[] = [];
    let savedConnectionId: string | undefined;
    const execute = async (action: PluginReference, input: unknown, signal: AbortSignal) => {
      const operation = DatabaseOperationInputV1Schema.safeParse(input);
      if (operation.success && operation.data.oneTimeConnection) credentialHandoffs++;
      const result = await daemon.invokeAction(typeof action === 'string' ? action : action.localId, projectNativeJsonValueForTransport(input), { ...person, signal }).catch((error: unknown) => {
        actionFailure = isPluginError(error) ? error.code : 'unclassified';
        if (!isPluginError(error)) throw error;
        const wireFailure = projectNativeJsonValueForTransport(contributedActionFailureResult.project({
          errorCode: error.code, error: error.message, data: error.data,
        }));
        inspectOutput(wireFailure);
        const failure = contributedActionFailureResult.read(wireFailure);
        if (!failure) throw new Error('Expected the daemon Action refusal');
        const { failureCause } = failure.data;
        actionNativeFailure = failureCause && 'nativeErrorCode' in failureCause ? failureCause.nativeErrorCode : undefined;
        throw new PluginError({ ...failure.data, code: failure.errorCode, message: failure.error });
      });
      inspectOutput(result);
      if (operation.success) results.push(DatabaseOperationResultV1Schema.parse(result));
      if ((typeof action === 'string' ? action : action.localId) === databaseActionLocalIdV1(DATABASE_TARGETS_CONNECT_ACTION_ID_V1)) {
        const { target } = DatabaseDescriptorV1Schema.parse(result);
        if (target.kind !== 'connection') throw new Error('Expected the new saved connection');
        savedConnectionId = target.connectionId;
      }
      return result;
    };
    const controls = createPluginUiActionControlTestHost(async ({ action, input, signal }) => {
      try { return { ok: true, result: await execute(action, input, signal) }; }
      catch (error) {
        if (!isPluginError(error)) throw error;
        return { ok: false, errorCode: error.code, error: 'Database Action refused' };
      }
    });
    let route: string | undefined;
    const form = await createPluginUiTestkit({
      identity: { instanceId: 'connect-form', mountNonce: 'connect-form' }, authorPlugin, adapter: adapter(),
      surface: container === 'servicesPanel' ? databasesPanel : databaseRail,
      launchInput: projectNativeJsonValueForTransport({ scope }),
      surfaceContext: createSurfaceContextFixture({ mount: { kind: 'destination', destination: {
        pluginId: authorPlugin.id, localId: container === 'servicesPanel' ? 'databases-panel' : 'database-session-rail',
      }, container },
      target: container === 'servicesPanel' ? { kind: 'services' } : { kind: 'session', sessionId: 'session' } }),
      handlers: {
        executeAction: ({ action, input, signal }) => action === databaseActionLocalIdV1(DATABASE_TARGETS_LIST_ACTION_ID_V1)
          ? { targets: [], completeness: { complete: true } }
          : execute(action, input, signal),
        openSurface: ({ subPath }) => {
          route = subPath?.replace(/^~run-on\/[^/]+\/[^/]+\/[^/]+\//u, '');
        },
      },
    });
    let machineReady = initialMachine === 'ready';
    const mountPage = async (subPath: string, mountNonce: string) => {
      let pending: { producer: Producer; invocation: PluginDynamicResourceInvocationOptionsV1 } | undefined;
      let hostApi: PluginUiHostApi | undefined;
      let page: PluginUiTestkit | undefined;
      let initialInvalidation: string | undefined;
      const content = async (binding = pending) => {
        if (!binding) throw new Error('No Workbench producer');
        const text = String(await binding.producer.read(binding.invocation));
        inspectOutput(text);
        return { contentType: 'application/json', digest: `sha256:${computeSha256HexDigest(text)}`,
          bytes: new TextEncoder().encode(text) };
      };
      page = await createPluginUiTestkit({
        identity: { instanceId: 'connected-page', mountNonce }, authorPlugin, subPath,
        surfaceContext: { ...surfaceContext, machineConnectionPending: !machineReady && initialMachine === 'pending',
          machineExecutionReady: machineReady }, adapter: adapter(),
        surface: context => {
          hostApi ??= { ...context.hostApi, async watchResource(...args: Parameters<typeof context.hostApi.watchResource>) {
            const handle = await context.hostApi.watchResource(...args);
            if (!pending) throw new Error('No Workbench subscription');
            const { producer, invocation: { signal } } = pending;
            subscriptions.set(handle.subscriptionId, producer);
            signal.addEventListener('abort', () => {
              subscriptions.delete(handle.subscriptionId);
              retired.push(Promise.resolve(producer.dispose()));
            }, { once: true });
            return { ...handle, initialSnapshot: await content() };
          } };
          const entry = workbenchPage({ ...context, hostApi }) as ReactElement<{ children: ReactNode }>;
          return cloneElement(entry, undefined, <PluginUiHostPresentationScope environment={projectHappierUiEnvironment(context.surface)} presentationHost={{
            renderActionControl: ({ control, presentation }) => <Button title={presentation.title}
              disabled={!control || presentation.disabled} onPress={() => controls.press(presentation.title)} />,
            renderSavedSecretChoiceList: ({ onSelect }) => <Button title="Choose my database Saved Secret" onPress={() => {
              enteredCredential = true;
              onSelect?.({ ref: savedSecretRef, resourceRevision: 1 });
            }} />,
            renderCodeBlock: () => null, renderIcon: () => null, renderMarkdown: () => null,
            renderPopover: popover => popover.open ? popover.content({ maxHeight: 800, requestClose: popover.onRequestClose }) : null,
          }}>{entry.props.children}</PluginUiHostPresentationScope>);
        },
        handlers: {
          async watchResource({ input, signal }) {
            if (!machineReady) {
              actionFailure = 'plugin_resource_transport_unavailable';
              throw new PluginError({ code: actionFailure });
            }
            const launchInput = DatabaseDescribeInputV1Schema.parse(input);
            const demand = daemon.registration('resources', DATABASE_CONNECTION_RESOURCE_ID_V1)!;
            const invocation = createTestResourceInvocationContext({ ...person, signal, secrets, databaseEngines,
              context: { kind: 'surface', mountInstanceKey: mountNonce, launchInput } });
            const producer = await demand.createProducer!(invocation);
            const binding = { producer, invocation };
            pending = binding;
            await producer.observe?.(() => {
              void content(binding).then(({ digest }) => {
                if (signal.aborted) return;
                if (page) page.invalidateResource(DATABASE_CONNECTION_RESOURCE_ID_V1, digest);
                else initialInvalidation = digest;
              });
            }, invocation);
            return { digest: (await content()).digest };
          },
          readResource: () => content(),
          executeAction: ({ action, input, signal }) => execute(action, input, signal),
          actionControl: controls.handler,
          presentActionFailure: ({ failure }) => {
            inspectOutput(failure);
            return {
              reason: failure.errorCode === 'plugin_resource_transport_unavailable' ? transportRefusalReason
                : failure.message ?? failure.error ?? failure.errorCode,
              nextStep: null,
              technicalDetails: [],
            };
          },
          replacePageLocation: ({ subPath: path }) => path,
          deviceState: request => ({ status: 'ready', value: request.key?.includes('database-console') ? { sql, history: [] } : null }),
          setUnsavedChanges: async () => {},
        },
      });
      const digest = initialInvalidation;
      if (digest) await act(async () => page?.invalidateResource(DATABASE_CONNECTION_RESOURCE_ID_V1, digest));
      return page;
    };
    let page: PluginUiTestkit | undefined;
    try {
      if (refusal) endpoint = await startRefusingDatabase(refusal);
      await form.press(await form.findByRole('button', { name: 'Connect a database' }));
      await form.press(await form.getByRole('radio', { name: 'A database server, once, Its address, forgotten when you close it' }));
      const field = document.querySelector<HTMLInputElement>('input[aria-label="Connection string"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, endpoint?.address ?? address);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await form.press(await form.getByRole('button', { name: 'Connect once' }));
      await vi.waitFor(() => expect(route).toBeDefined());
      page = await mountPage(route!, 'initial');
      const retryButton = { name: 'Try again' };
      if (refusal) {
        const { code, nativeCode, title, reason } = databaseRefusals[refusal];
        await vi.waitFor(() => {
          expect(actionFailure).toBe(code);
          expect(actionNativeFailure).toBe(nativeCode);
        });
        await vi.waitFor(async () => {
          expect(await page?.queryByText(title)).toBeTruthy();
          expect(await page?.queryByText(reason)).toBeTruthy();
          expect(await page?.queryByText('Connect this database again')).toBeTruthy();
        });
        expect(await page.queryByRole('button', retryButton)).toBeUndefined();
        expect(credentialHandoffs).toBe(1);
        expect(route).not.toContain(refusalCanary);
        expect(disclosed).toBe(false);
        return;
      }
      if (initialMachine === 'unavailable') {
        await vi.waitFor(async () => expect(await page?.queryByText(transportRefusalReason)).toBeTruthy());
      }
      if (!machineReady) {
        machineReady = true;
        await page.updateSurface({ ...surfaceContext, machineConnectionPending: false, machineExecutionReady: true });
      }
      if (initialMachine === 'unavailable') {
        const misleadingRetry = await page.queryByRole('button', retryButton);
        if (misleadingRetry) await page.press(misleadingRetry);
        await vi.waitFor(async () => {
          expect(await page?.queryByText(transportRefusalReason), 'The page keeps the original transport refusal').toBeTruthy();
          expect(await page?.queryByText('Connect this database again')).toBeTruthy();
        });
        expect(await page.queryByRole('button', retryButton)).toBeUndefined();
        const firstRoute = route;
        await form.press(await form.getByRole('button', { name: 'Connect once' }));
        await vi.waitFor(() => expect(route).not.toBe(firstRoute));
        await page.updatePageLocation(route!);
      }
      await vi.waitFor(async () => expect(await form.queryByRole('button', { name: 'Connect once' }), actionFailure).toBeUndefined());
      await form.dispose();
      if (queryOnly) {
        await page.findByRole('button', { name: 'Run' });
        expect(await page.queryByRole('button', { name: 'Insights' })).toBeUndefined();
        expect(await page.queryByRole('button', { name: 'Overview' })).toBeUndefined();
        expect(await page.queryByRole('button', { name: 'Save connection' })).toBeTruthy();
        await vi.waitFor(() => expect(controls.presentation('Run')?.disabled).toBe(false));
        await act(async () => controls.press('Run'));
        await vi.waitFor(() => {
          const ran = results.some(result => {
            if (!result.ok || result.operation !== 'statement.run') return false;
            const cell = result.results[0]?.rows[0]?.cells[0];
            return cell?.type === 'integer' && cell.value === '73142';
          });
          expect(ran, actionFailure).toBe(true);
        });
        expect(results.filter(result => result.ok && result.operation !== 'describe' && result.operation !== 'statement.run'))
          .toEqual([]);
        expect(disclosed).toBe(false);
        return;
      }
      await page.updatePageLocation(`${route}/insights`);
      const hasStatistics = () => results.filter(result => result.ok && result.operation === 'stats.read'
        && result.observation.status === 'available' && result.observation.group === 'statements').length;
      if (mode === 'enabled from Insights') {
        await page.findByRole('button', { name: 'Enable statistics' });
        await act(async () => controls.press('Enable statistics'));
        await vi.waitFor(() => expect(results.some(result => result.ok && result.operation === 'stats.enable'
          && result.status === 'enabled'), 'Enable statistics succeeds on the held connection: ' + actionFailure).toBe(true));
      }
      if (mode === 'enabled externally') {
        await page.findByRole('button', { name: 'Enable statistics' });
        extension.installed = true;
        await page.press(await page.findByRole('button', { name: 'Refresh' }));
      }
      await vi.waitFor(() => expect(hasStatistics(), 'Insights reads available statement statistics').toBeGreaterThan(0));
      for (let refresh = 0; refresh < 2; refresh++) {
        const before = hasStatistics();
        await page.press(await page.findByRole('button', { name: 'Refresh' }));
        await vi.waitFor(() => expect(hasStatistics(), `Refresh ${refresh + 1} reads statistics through the held connection`).toBeGreaterThan(before));
      }
      if (mode !== 'enabled externally') {
        const statement = (await page.getAllByRole('button')).find(row => row.name?.includes('SELECT * FROM public.invoices'));
        expect(statement).toBeDefined();
        await page.press(statement!);
        await page.press(await page.findByRole('button', { name: 'More' }));
        await page.press(await page.findByRole('menuitem', { name: 'Check for index suggestions' }));
        await vi.waitFor(async () => expect(await page?.queryByText('Index suggestions need the hypopg extension')).toBeTruthy());
      }
      await page.updatePageLocation(`${route}/console`);
      await page.findByRole('button', { name: 'Run' });
      await vi.waitFor(() => expect(controls.presentation('Run')?.disabled).toBe(false));
      await act(async () => controls.press('Run'));
      await vi.waitFor(() => {
        const selected = results.some(result => {
          if (!result.ok || result.operation !== 'statement.run') return false;
          const cell = result.results[0]?.rows[0]?.cells[0];
          return cell?.type === 'integer' && cell.value === '73142';
        });
        expect(selected, actionFailure).toBe(true);
      });
      expect(await page.queryByRole('button', { name: 'Save query' })).toBeUndefined();
      if (initialMachine === 'ready' && mode === 'already enabled') {
        const editor = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Code"]')!;
        const draft = sql + ' -- keep this draft';
        await act(async () => {
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editor, draft);
          editor.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await page.press(await page.getByRole('button', { name: 'Save connection' }));
        expect(await page.getByRole('button', { name: 'Cancel' })).toBeTruthy();
        await page.press(await page.getByRole('button', { name: 'Choose my database Saved Secret' }));
        expect((document.querySelector<HTMLInputElement>('input[aria-label="Connection name"]')?.value ?? '').length).toBeGreaterThan(0);
        await act(async () => controls.press('Save connection'));
        await vi.waitFor(() => expect(savedConnectionId, actionFailure).toBeDefined());
        expect((await collection.get(savedConnectionId!))?.value).toMatchObject({
          ownerAccountId: 'person', originScope: scope, savedSecretRef, engine: 'postgresql',
        });
        expect(await page.queryByRole('button', { name: 'Cancel' })).toBeUndefined();
        expect(document.querySelector('textarea[aria-label="Code"]')).toBe(editor);
        expect(editor.value).toBe(draft);
        expect(await page.getByRole('button', { name: 'Run' })).toBeTruthy();
      }
      await page.dispose();
      await Promise.all(retired);
      expect(subscriptions.size).toBe(0);
      page = await mountPage(route!, 'reloaded');
      await vi.waitFor(async () => expect(await page?.queryByText('Connect this database again')).toBeTruthy());
      expect(credentialHandoffs).toBe(1);
      expect(disclosed).toBe(false);
    } finally {
      await page?.dispose();
      await form.dispose();
      await Promise.all(retired);
      await daemon.dispose();
      await endpoint?.dispose?.();
    }
  },
);
