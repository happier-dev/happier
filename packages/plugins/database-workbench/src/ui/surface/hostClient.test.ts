import { expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
    DATABASE_CONNECTION_RESOURCE_ID_V1,
    type DatabaseSelectedRowsExportInputV1,
} from '@happier-dev/database-protocol';
import { DatabaseOperationInputV1Schema, type DatabaseDescriptorV1 } from '@happier-dev/plugin-sdk/database';
import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import { computeSha256HexDigest, PluginError } from '@happier-dev/plugin-sdk';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiSemanticSurfaceAdapter, type PluginUiTestkitHostHandlers } from '@happier-dev/plugin-sdk/testing';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import type { PluginUiHostApi, ResourceContent } from '@happier-dev/plugin-sdk/ui';
import type { PluginDynamicResourceInvocationOptionsV1 } from '@happier-dev/plugin-sdk/resources';
import { createHostWorkbenchClient } from './hostClient.js';
import { workbenchTargetKey, createWorkbenchInstance } from '../workbench.js';
import { createDatabaseConnectionResourceRuntime, type DatabaseOperationExecution } from '../../resources.js';
import { openDatabaseConnection } from '../../connection.js';
import { databaseOperationActions } from '../../operationActions.js';
import { databaseActionLocalIdV1 } from '@happier-dev/plugin-sdk/actions';
import { mintOneTimeConnectionId } from '../../targetIdentity.js';

const adapter: PluginUiSemanticSurfaceAdapter<null> = { async mount() { return {
  async snapshot() { return { revision: 1, nodes: [] }; }, async update() {}, async invoke() {}, async dispose() {},
}; } };

function createHostFixture(instanceId: string, handlers: PluginUiTestkitHostHandlers = {}) {
  return createPluginUiTestkit({
    identity: { instanceId, mountNonce: 'workbench-test' },
    authorPlugin: { id: 'happier.database', version: '0.0.0' },
    surface: null, surfaceContext: createSurfaceContextFixture(), adapter, handlers,
  });
}

it('publishes place changes once and keeps sort and paging local', async () => {
  const descriptor = createDatabaseDescriptorV1Fixture();
  const replacePageLocation = vi.fn<NonNullable<PluginUiTestkitHostHandlers['replacePageLocation']>>(
    async ({ subPath }) => subPath,
  );
  const fixture = await createHostFixture('workbench-navigation', { replacePageLocation });
  const client = createHostWorkbenchClient(fixture.context.hostApi, { pageLocation: true });
  const location = { targetKey: workbenchTargetKey(descriptor.target), mode: 'data' as const,
    relation: { schema: 'public', name: 'items' }, sort: [], page: { rows: 20, offset: 0 }, columns: [], fkTrail: [] };
  try {
    await client.navigate(location);
    await client.navigate({ ...location, page: { rows: 20, offset: 20 } });
    expect(replacePageLocation.mock.calls.map(([request]) => request.subPath)).toEqual(['data/public/items']);
    await client.openRoot();
    await client.navigate(location);
    expect(replacePageLocation.mock.calls.map(([request]) => request.subPath)).toEqual(['data/public/items', '', 'data/public/items']);
    client.observePageLocation?.('overview');
    await client.navigate(location);
    expect(replacePageLocation).toHaveBeenCalledTimes(4);
  } finally { client.dispose(); await fixture.dispose(); }
});

it('saves an export through the host download owner and the export download Action, with the rows and completeness it was given', async () => {
  const downloadFile = vi.fn<NonNullable<PluginUiTestkitHostHandlers['downloadFile']>>(async () => ({
    success: true, status: 'completed', transferId: 't1', destinationId: 'd1', name: 'invoices.csv', sizeBytes: 32, sha256: 'a'.repeat(64),
  }));
  const fixture = await createHostFixture('save-export', { downloadFile });
  try {
    const client = createHostWorkbenchClient(fixture.context.hostApi, { pageLocation: false });
    const result: DatabaseSelectedRowsExportInputV1['result'] = {
      columns: [{ name: 'id', nativeType: 'int8', semanticType: 'integer', nullable: false }],
      rows: [{ cells: [{ type: 'integer', value: '48212' }] }],
      completeness: { complete: false, reason: 'page', continuation: { kind: 'offset',
        binding: { target: createDatabaseDescriptorV1Fixture().target,
          relation: { schema: 'public', name: 'invoices' }, columns: [], order: [] }, offset: 1 } },
    };
    await expect(client.saveExport({ format: 'csv', result })).resolves.toMatchObject({ success: true, status: 'completed' });
    expect(downloadFile).toHaveBeenCalledTimes(1);
    const [{ request }] = downloadFile.mock.calls[0]!;
    // The host fills the destination; the plugin names the Action and hands over exactly what it serializes.
    expect(request.action).toEqual({ pluginId: 'happier.database', localId: 'rows/export-download' });
    expect(request.input).not.toHaveProperty('destination');
    expect(request.input).toMatchObject({ format: 'csv', result: { completeness: { complete: false } } });
  } finally { await fixture.dispose(); }
});

it('preserves demand admission refusal without reconnecting through an ordinary Action', async () => {
  const unavailable = vi.fn(() => { throw new Error('A refused demand never falls back to another read path'); });
  const fixture = await createHostFixture('refused-demand', { readResource: unavailable, executeAction: unavailable });
  const client = createHostWorkbenchClient({
    ...fixture.context.hostApi,
    async watchResource() { throw new PluginError({ code: 'database_read_unavailable' }); },
  }, { pageLocation: false });
  const release = client.subscribeOwnWrites(() => {});
  try {
    await expect(client.operation({ operation: 'describe', target: createDatabaseDescriptorV1Fixture().target }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'database_read_unavailable' });
    expect(unavailable).not.toHaveBeenCalled();
  } finally {
    release();
    await fixture.dispose();
  }
});

it('preserves the typed failure of the initial watched connection snapshot', async () => {
  const failureCause = { phase: 'database.connection.open', errorClass: 'Error', errorCode: 'database_engine_error',
    httpStatus: null, nativeErrorCode: '28000' } as const;
  const executeAction = vi.fn(() => { throw new Error('A refused snapshot cannot reconnect through an Action'); });
  const fixture = await createHostFixture('refused-snapshot', { executeAction });
  const client = createHostWorkbenchClient({
    ...fixture.context.hostApi,
    async watchResource() { return { subscriptionId: 'watched', dispose() {} }; },
    async readResource() {
      throw new PluginError({ code: 'database_engine_error', failureCause, effectAttempted: false,
        details: { requestId: 'connection-request' } });
    },
  }, { pageLocation: false });
  try {
    await expect(client.describe(createDatabaseDescriptorV1Fixture().target, new AbortController().signal))
      .rejects.toMatchObject({ code: 'database_engine_error', details: { requestId: 'connection-request' },
        data: { failureCause, effectAttempted: false } });
    expect(executeAction).not.toHaveBeenCalled();
  } finally { client.dispose(); await fixture.dispose(); }
});

it('releases a pending connection demand on runtimes without DOMException', async () => {
  const fixture = await createHostFixture('released-demand');
  const disposeWatch = vi.fn(async () => {});
  const client = createHostWorkbenchClient({
    ...fixture.context.hostApi,
    async watchResource() { return { subscriptionId: 'pending', dispose: disposeWatch }; },
  }, { pageLocation: false });
  const target = createDatabaseDescriptorV1Fixture().target;
  const pending = client.describe(target, new AbortController().signal);
  const outcome = pending.catch((error: unknown) => error);
  vi.stubGlobal('DOMException', undefined);
  try {
    if (!client.releaseReadDemand) throw new Error('Expected the mounted host to support releasing read demand');
    client.releaseReadDemand(target);
    await expect(outcome).resolves.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(disposeWatch).toHaveBeenCalledOnce());
  } finally {
    vi.unstubAllGlobals();
    await fixture.dispose();
  }
});

it('settles an aborted read while its shared connection watch is still opening', async () => {
  const descriptor = createDatabaseDescriptorV1Fixture();
  const target = descriptor.target;
  const snapshot = JSON.stringify({ descriptor, ownWriteRevision: 0, relationRevisions: [] });
  const digest = `sha256:${computeSha256HexDigest(snapshot)}`;
  let admitWatch!: (value: { digest: string }) => void;
  const admission = new Promise<{ digest: string }>(resolve => { admitWatch = resolve; });
  let markOpened!: () => void;
  const opened = new Promise<void>(resolve => { markOpened = resolve; });
  const fixture = await createHostFixture('cancelled-waiter', {
    watchResource() {
      markOpened();
      return admission;
    },
    readResource: async () => ({ digest, contentType: 'application/json', bytes: new TextEncoder().encode(snapshot) }),
  });
  const client = createHostWorkbenchClient(fixture.context.hostApi, { pageLocation: false });
  const request = new AbortController();
  const settled = vi.fn();
  const reading = client.operation({ operation: 'describe', target }, request.signal).catch(settled);
  const otherReader = client.describe(target, new AbortController().signal);
  try {
    await opened;
    request.abort();
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(settled).toHaveBeenCalledWith(request.signal.reason);
    admitWatch({ digest });
    await expect(otherReader).resolves.toMatchObject({ descriptor, connection: 'watch' });
  } finally {
    admitWatch({ digest });
    client.dispose();
    await Promise.allSettled([reading, otherReader]);
    await fixture.dispose();
  }
});

it.each([['snapshot', 0], ['digest only', 1], ['legacy without a digest', 1]] as const)(
  'opens a watched connection from a %s acknowledgement with %i follow-up reads', async (acknowledgement, reads) => {
    const descriptor = createDatabaseDescriptorV1Fixture();
    const payload = JSON.stringify({ descriptor, ownWriteRevision: 0, relationRevisions: [] });
    const content = { digest: `sha256:${computeSha256HexDigest(payload)}`,
      contentType: 'application/json', bytes: new TextEncoder().encode(payload) };
    const readResource = vi.fn(async () => content);
    const watchResource = vi.fn<PluginUiHostApi['watchResource']>(async () => ({
      subscriptionId: 'watched-connection',
      dispose() {},
      ...(acknowledgement === 'legacy without a digest' ? {} : { admittedDigest: content.digest }),
      ...(acknowledgement === 'snapshot' ? { initialSnapshot: content } : {}),
    }));
    const fixture = await createHostFixture(`watched-connection-${acknowledgement}`, { readResource });
    const client = createHostWorkbenchClient({ ...fixture.context.hostApi, watchResource }, { pageLocation: false });
    try {
      const { target } = descriptor;
      await expect(client.describe(target, new AbortController().signal)).resolves.toEqual({ descriptor, connection: 'watch' });
      expect(watchResource).toHaveBeenCalledTimes(1);
      expect(readResource).toHaveBeenCalledTimes(reads);
    } finally { client.dispose(); await fixture.dispose(); }
  },
);

it('relays the exact Environment describe and read without a subscription when the watch transport is absent', async () => {
  const descriptor = { ...createDatabaseDescriptorV1Fixture(), target: {
    kind: 'deployment_service', environment: { serverId: 'home', projectSourceId: 'project', environmentId: 'environment' },
    deploymentId: 'deployment', targetLinkId: 'link', serviceId: 'postgres', database: 'selected',
  } } as const satisfies DatabaseDescriptorV1;
  const executeAction = vi.fn<NonNullable<PluginUiTestkitHostHandlers['executeAction']>>(async ({ action, input }) => {
    expect(input).toMatchObject({ target: descriptor.target });
    expect(input).not.toHaveProperty('subscriptionId');
    switch (action) {
      case databaseActionLocalIdV1(databaseOperationActions.describe.id):
        return projectNativeJsonValueForTransport({ ok: true, operation: 'describe', descriptor });
      case databaseActionLocalIdV1(databaseOperationActions['schemas.list'].id):
        return { ok: true, operation: 'schemas.list', schemas: [{ name: 'selected' }], completeness: { complete: true } };
      default: throw new Error('Unexpected Action');
    }
  });
  const fixture = await createHostFixture('absent-environment-watch', {
    executeAction,
    async watchResource() { throw new PluginError({ code: 'plugin_resource_transport_unavailable' }); },
  });
  const client = createHostWorkbenchClient(fixture.context.hostApi, { pageLocation: true, pageTarget: descriptor.target });
  try {
    const signal = new AbortController().signal;
    await expect(client.describe(descriptor.target, signal)).resolves.toEqual({ descriptor, connection: 'standalone' });
    await expect(client.operation({ operation: 'schemas.list', target: descriptor.target, page: { rows: 20 } }, signal))
      .resolves.toMatchObject({ ok: true, schemas: [{ name: 'selected' }] });
    expect(executeAction).toHaveBeenCalledTimes(2);
  } finally { client.dispose(); await fixture.dispose(); }
});

it('shares one admitted demand when the same target arrives in a different property order', async () => {
  const descriptor = createDatabaseDescriptorV1Fixture();
  const signal = new AbortController().signal;
  const watchResource = vi.fn<PluginUiHostApi['watchResource']>().mockRejectedValue(new PluginError({ code: 'database_read_unavailable' }));
  const fixture = await createHostFixture('canonical-target');
  const client = createHostWorkbenchClient({ ...fixture.context.hostApi, watchResource }, { pageLocation: false });
  const reordered = Object.fromEntries(Object.entries(descriptor.target).reverse());
  try {
    await expect(client.operation({ operation: 'describe', target: descriptor.target }, signal)).rejects.toMatchObject({ code: 'database_read_unavailable' });
    const target = DatabaseOperationInputV1Schema.parse({ operation: 'describe', target: reordered }).target;
    // Simulate a second source carrying the same already typed target with different insertion order.
    const fromLaunch = Object.assign(reordered, target) as typeof target;
    await expect(client.operation({ operation: 'describe', target: fromLaunch }, signal)).rejects.toMatchObject({ code: 'database_read_unavailable' });
    expect(watchResource).toHaveBeenCalledTimes(1);
  } finally {
    client.dispose();
    await fixture.dispose();
  }
});

it('reconnects a failed catalogue demand on explicit Refresh and keeps the recovered watch', async () => {
  const descriptor = createDatabaseDescriptorV1Fixture();
  const targetKey = workbenchTargetKey(descriptor.target);
  const content = JSON.stringify({ descriptor, ownWriteRevision: 0, relationRevisions: [] });
  const initialSnapshot = { contentType: 'application/json', digest: `sha256:${computeSha256HexDigest(content)}`,
    bytes: new TextEncoder().encode(content) };
  const fixture = await createHostFixture('catalogue-retry', {
    async executeAction({ input: operand }) {
      expect(DatabaseOperationInputV1Schema.parse(operand)).toMatchObject({ operation: 'schemas.list', subscriptionId: 'recovered' });
      return { ok: true, operation: 'schemas.list', schemas: [{ name: 'recovered' }], completeness: { complete: true } };
    },
  });
  const watchResource = vi.fn<PluginUiHostApi['watchResource']>()
    .mockRejectedValueOnce(new PluginError({ code: 'plugin_resource_aborted', details: { requestId: 'refused-watch' } }))
    .mockResolvedValue({ subscriptionId: 'recovered', initialSnapshot, dispose: async () => {} });
  const client = createHostWorkbenchClient({ ...fixture.context.hostApi, watchResource }, { pageLocation: false });
  const instance = createWorkbenchInstance({ client, scope: { kind: 'catalog' }, selectedTarget: descriptor,
    location: { targetKey, mode: 'overview', sort: [], columns: [], page: { rows: 40, offset: 0 }, fkTrail: [] },
    cataloguePageRows: 40, statementRanges: () => [], consoleStorage: () => ({ read: async () => null, write: async () => {} }) });
  const catalogue = instance.relations(targetKey);
  const unsubscribe = catalogue.subscribe(() => {});
  try {
    await catalogue.demand();
    expect(catalogue.get()).toMatchObject({ status: 'failed', error: { code: 'plugin_resource_aborted', details: { requestId: 'refused-watch' } } });
    catalogue.refresh();
    await catalogue.demand();
    expect(catalogue.get()).toMatchObject({ status: 'ready', data: { schemas: [{ name: 'recovered' }] } });
    instance.refresh(targetKey);
    await catalogue.demand();
    expect(catalogue.get()).toMatchObject({ status: 'ready', data: { schemas: [{ name: 'recovered' }] } });
    expect(watchResource).toHaveBeenCalledTimes(2);
  } finally { unsubscribe(); instance.close(); client.dispose(); await fixture.dispose(); }
});

it.each(['snapshot', 'digest', 'legacy'] as const)('reuses watch bytes when supplied and refreshes both workbenches from producer revisions (%s)', async watch => {
  const directory = await mkdtemp(join(tmpdir(), 'dbw-host-demand-'));
  const path = join(directory, 'database.sqlite');
  const database = openSqliteDatabaseSync(path);
  database.exec("CREATE TABLE first(id INTEGER PRIMARY KEY, label TEXT); INSERT INTO first VALUES(1, 'before'); CREATE TABLE second(id INTEGER PRIMARY KEY, label TEXT); INSERT INTO second VALUES(1, 'before');");
  database.close();
  const target = { kind: 'connection', ownerAccountId: 'account', connectionId: 'selected' } as const;
  const descriptor: DatabaseDescriptorV1 = { target, label: 'Selected', engine: 'sqlite', origin: { label: 'Manual' },
    capabilities: [], access: { canRead: true, canWrite: true }, placement: {
      serverId: 'home', accountId: 'account', machineId: 'machine', installationId: 'installation',
    } };
  let connections = 0;
  let releases = 0;
  let reads = 0;
  let resourceReads = 0;
  let deliverInvalidations = true;
  const readInvocations: string[] = [];
  const controllers = [new AbortController(), new AbortController()];
  const runtime = createDatabaseConnectionResourceRuntime({ resolve: async input => {
    connections++;
    return { descriptor, connection: await openDatabaseConnection({
      connectionString: await input.secrets.readSavedSecret('selected-secret'), access: 'read', signal: input.signal }) };
  } });
  const unavailable = () => { throw new Error('No nested Action or resource call'); };
  const producers = await Promise.all(controllers.map(async controller => {
    const options: PluginDynamicResourceInvocationOptionsV1 = { signal: controller.signal,
      context: { kind: 'surface', mountInstanceKey: String(controllers.indexOf(controller)), launchInput: { operation: 'describe', target } },
      requesterAccount: { accountId: 'account' }, secrets: { readSavedSecret: async () => pathToFileURL(path).toString() },
      resources: { describe: unavailable, read: unavailable, watch: unavailable, invokeDemand: unavailable, notifyDemands: unavailable },
      readAction: unavailable, observeAction: unavailable };
    const producer = await runtime.createProducer!(options);
    return { producer, options };
  }));
  const mounts = await Promise.all(producers.map(async ({ producer, options }, index) => {
    let subscriptionId: string | undefined;
    const content = async (): Promise<ResourceContent> => {
      reads++;
      const text = String(await producer.read(options));
      return { contentType: 'application/json', digest: `sha256:${computeSha256HexDigest(text)}`, bytes: new TextEncoder().encode(text) };
    };
    // Only the host transport is substituted. Resource producer, SQLite reads, cache and drafts are real.
    const fixture = await createHostFixture(`mounted-${index}`, {
      readResource: () => {
        resourceReads++;
        return content();
      },
      async watchResource({ signal }) {
        const observation = await producer.observe(async () => {
          const value = await content();
          if (deliverInvalidations && !signal.aborted) fixture.invalidateResource(DATABASE_CONNECTION_RESOURCE_ID_V1, value.digest);
        }, options);
        signal.addEventListener('abort', () => { releases++; void observation.dispose(); }, { once: true });
        return { digest: (await content()).digest };
      },
      async executeAction({ input: operand }) {
        const input = DatabaseOperationInputV1Schema.parse(operand);
        expect(subscriptionId).toBeDefined();
        expect(input.subscriptionId, 'read invokes the already admitted mounted demand').toBe(subscriptionId);
        readInvocations.push(input.operation);
        // The Action runtime projects the private held-demand execution to its public result.
        const execution = await producer.invoke!(input, { signal: options.signal }) as DatabaseOperationExecution;
        return projectNativeJsonValueForTransport(execution.result);
      },
      setUnsavedChanges: async () => {},
    });
    const hostApi = fixture.context.hostApi;
    const host: PluginUiHostApi = {
      ...hostApi,
      async watchResource(...args) {
        const handle = await hostApi.watchResource(...args);
        subscriptionId = handle.subscriptionId;
        if (watch === 'snapshot') return { ...handle, initialSnapshot: await content() };
        return watch === 'digest' ? handle : { subscriptionId, dispose: handle.dispose };
      },
    };
    const targetKey = workbenchTargetKey(target);
    const instance = createWorkbenchInstance({ client: createHostWorkbenchClient(host, { pageLocation: false }),
      scope: { kind: 'catalog' }, selectedTarget: descriptor,
      location: { targetKey, relation: { schema: 'main', name: 'first' }, mode: 'data', sort: [], columns: ['id', 'label'], page: { rows: 40, offset: 0 }, fkTrail: [] },
      cataloguePageRows: 40, statementRanges: () => [], consoleStorage: () => ({ read: async () => null, write: async () => {} }) });
    return { fixture, instance };
  }));
  const instances = mounts.map(mount => mount.instance);
  try {
    const pages = instances.flatMap(instance => ['first', 'second'].map(name => instance.page({ ...instance.local.get('location'), relation: { schema: 'main', name } })));
    await Promise.all(pages.map(page => page.demand()));
    for (const page of pages) expect(page.get().data?.rows[0]?.cells[1]).toMatchObject({ value: 'before' });
    const baselineReads = watch === 'snapshot' ? 0 : mounts.length;
    expect(resourceReads).toBe(baselineReads);
    const before = [...readInvocations];
    const held = pages.map(page => page.get().data);
    for (const { producer } of producers) await producer.notify!({ target: { ...target, connectionId: 'unrelated' } });
    await Promise.all(pages.map(page => page.demand()));
    expect(readInvocations).toEqual(before);
    expect(pages.map(page => page.get().data)).toEqual(held);
    const write = await openDatabaseConnection({ connectionString: pathToFileURL(path).toString(), access: 'write' });
    try {
      expect(await write.execute({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction',
        statements: [{ sql: "UPDATE first SET label='after';", parameters: [] }, { sql: "UPDATE second SET label='after';", parameters: [] }] }))
        .toMatchObject({ ok: true });
    } finally { await write.close(); }
    for (const { producer } of producers) await producer.notify!({ target, relation: { schema: 'main', name: 'first' } });
    await vi.waitFor(async () => {
      await Promise.all(pages.map(page => page.demand()));
      for (const index of [0, 2]) expect(pages[index]?.get().data?.rows[0]?.cells[1]).toMatchObject({ value: 'after' });
    });
    for (const index of [1, 3]) expect(pages[index]?.get().data).toBe(held[index]);
    expect(readInvocations.slice(before.length)).toEqual(['rows.read', 'rows.read']);
    for (const { producer } of producers) await producer.notify!({ target, relation: { schema: 'main', name: 'second' } });
    await vi.waitFor(async () => {
      await Promise.all(pages.map(page => page.demand()));
      for (const page of pages) expect(page.get().data?.rows[0]?.cells[1]).toMatchObject({ value: 'after' });
    });
    expect(resourceReads).toBe(baselineReads + 2 * mounts.length);
    const beforeGap = readInvocations.length;
    const gapSnapshots = pages.map(page => page.get().data);
    // The host delivers only the most recent level-triggered invalidation.
    deliverInvalidations = false;
    await Promise.all(producers.map(async ({ producer, options }, index) => {
      for (const name of ['first', 'second', 'first']) await producer.notify!({ target, relation: { schema: 'main', name } });
      const latest = String(await producer.read(options));
      mounts[index]!.fixture.invalidateResource(DATABASE_CONNECTION_RESOURCE_ID_V1, `sha256:${computeSha256HexDigest(latest)}`);
    }));
    await vi.waitFor(async () => {
      await Promise.all(pages.map(page => page.demand()));
      for (const [index, page] of pages.entries()) expect(page.get().data).not.toBe(gapSnapshots[index]);
    });
    expect(resourceReads).toBe(baselineReads + 3 * mounts.length);
    expect(readInvocations.slice(beforeGap).filter(operation => operation === 'rows.read')).toHaveLength(pages.length);
    expect(connections).toBe(2);
    expect(reads).toBeGreaterThan(0);
    instances.forEach(instance => instance.close());
    await vi.waitFor(() => expect(releases).toBe(2));
  } finally {
    instances.forEach(instance => instance.close());
    await Promise.all(mounts.map(mount => mount.fixture.dispose()));
    controllers.forEach(controller => controller.abort());
    await Promise.all(producers.map(({ producer }) => producer.dispose()));
    await rm(directory, { recursive: true, force: true });
  }
}, 30_000); // Real SQLite worker startup, rather than an in-process database substitute.

it.each([false, true])('protects staged changes through the host unsaved owner with pageLocation=%s', async pageLocation => {
  const unsaved: boolean[] = [];
  // The mounted host is the external boundary; staging and its lifetime stay real.
  const fixture = await createHostFixture('unsaved-changes', { setUnsavedChanges() {} });
  const hostApi = fixture.context.hostApi;
  const host: PluginUiHostApi = {
    ...hostApi,
    async setUnsavedChanges(isDirty) {
      await hostApi.setUnsavedChanges(isDirty);
      unsaved.push(isDirty);
    },
  };
  const descriptor = createDatabaseDescriptorV1Fixture();
  const targetKey = workbenchTargetKey(descriptor.target);
  const relation = { schema: 'public', name: 'items' };
  const instance = createWorkbenchInstance({
    client: createHostWorkbenchClient(host, { pageLocation }),
    scope: { kind: 'worktree', accountId: 'account', installationId: 'installation', projectKey: 'project',
      workspace: { serverId: 'home', machineId: 'machine', workspaceId: 'workspace', rootPath: '/project' } },
    location: { targetKey, relation, mode: 'data', sort: [], columns: [], page: { rows: 40, offset: 0 }, fkTrail: [] },
    selectedTarget: descriptor, cataloguePageRows: 40, statementRanges: () => [],
    consoleStorage: () => ({ read: async () => null, write: async () => {} }),
  });
  try {
    const change = { targetKey, relation, rowKey: 'row', label: 'Row', change: {
      kind: 'delete' as const, key: [{ column: 'id', value: { type: 'integer' as const, value: '1' } }],
    } };
    instance.drafts.stage(instance.draftKey(change), change);
    await vi.waitFor(() => expect(unsaved).toEqual([true]));
    instance.drafts.discard();
    await vi.waitFor(() => expect(unsaved).toEqual([true, false]));
  } finally {
    instance.close();
    await fixture.dispose();
  }
});

it('attaches a one-time address only to its own one-time target, on the demand watch and on every operation', async () => {
  const oneTime = { kind: 'connection', ownerAccountId: 'person', connectionId: mintOneTimeConnectionId() } as const;
  const saved = { kind: 'connection', ownerAccountId: 'person', connectionId: 'saved' } as const;
  const oneTimeConnection = { connectionString: 'postgresql://u:CANARY@h/d',
    placement: { accountId: 'person', serverId: 'server', machineId: 'machine', installationId: 'installation' } };
  const watched: unknown[] = [];
  const executed: unknown[] = [];
  const fixture = await createHostFixture('one-time-operand', {
    async executeAction({ input }) {
      executed.push(input);
      return { ok: true, operation: 'schemas.list', schemas: [], completeness: { complete: true } };
    },
  });
  let held: typeof oneTimeConnection | undefined = oneTimeConnection;
  const watchResource = vi.fn<PluginUiHostApi['watchResource']>(async (_resource, _listener, options) => {
    watched.push(options?.input);
    const target = (options?.input as { target: DatabaseDescriptorV1['target'] }).target;
    const payload = JSON.stringify({ descriptor: { ...createDatabaseDescriptorV1Fixture(), target }, ownWriteRevision: 0, relationRevisions: [] });
    const content = { digest: `sha256:${computeSha256HexDigest(payload)}`, contentType: 'application/json', bytes: new TextEncoder().encode(payload) };
    return { subscriptionId: `watch-${watched.length}`, dispose() {}, admittedDigest: content.digest, initialSnapshot: content };
  });
  const client = createHostWorkbenchClient({ ...fixture.context.hostApi, watchResource },
    { pageLocation: false, oneTimeConnection: () => held });
  const signal = new AbortController().signal;
  const list = (target: DatabaseDescriptorV1['target']) => client.operation({ operation: 'schemas.list', target, page: { rows: 20 } }, signal);
  try {
    await list(oneTime);
    await list(saved);
    // A closed page's hold is gone: nothing is attached and the daemon reports the connection ended.
    held = undefined;
    await list(oneTime);
    expect(watched).toEqual([
      { operation: 'describe', target: oneTime, oneTimeConnection },
      { operation: 'describe', target: saved },
    ]);
    expect(executed).toEqual([
      expect.objectContaining({ target: oneTime, oneTimeConnection, subscriptionId: 'watch-1' }),
      expect.not.objectContaining({ oneTimeConnection: expect.anything() }),
      expect.not.objectContaining({ oneTimeConnection: expect.anything() }),
    ]);
  } finally {
    client.dispose();
    await fixture.dispose();
  }
});
