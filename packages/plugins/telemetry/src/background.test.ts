import { DatabaseSync } from 'node:sqlite';
import { connect, createServer, Server } from 'node:net';
import { once } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { DaemonDatabase, DaemonDatabaseRow, DaemonDatabaseService, DaemonDatabaseValue } from '@happier-dev/plugin-sdk/storage';
import { DATABASE_CAPTURE_PLUGIN } from './manifest.js';
import { createCaptureSqliteFixture } from './testing/sqlite.js';

describe('local capture background lifecycle', () => {
 it('binds before opening cold storage and preserves the allocation refusal on the first Capture read', async () => {
  const { createCaptureBackgroundOwner } = await import('./background.js');
  const owner = createCaptureBackgroundOwner();
  const fixture = createCaptureSqliteFixture();
  const lifetime = new AbortController();
  const ready = Promise.withResolvers<void>();
  const projectScope = { serverId: 'home', machineId: 'machine', projectId: 'selected' };
  const opening = Promise.withResolvers<void>();
  const settled = Promise.withResolvers<void>();
  let headroom = false;
  let initialized = false;
  let databaseOpens = 0;
  let checkpointReads = 0;
  const running = owner.run({ signal: lifetime.signal, services: {
   storage: { daemon: { async database(_name, options) {
    databaseOpens++;
    if (!headroom) {
     opening.resolve();
     await settled.promise;
     throw new PluginError({ code: 'daemon_database_quota_exceeded' });
    }
    if (!initialized) {
     for (const migration of options.migrations ?? []) await migration.up(fixture.db);
     initialized = true;
    }
    return fixture.db;
   }, async get() { checkpointReads++; return null; } } },
   events: { host: { subscribe() { ready.resolve(); return { dispose() {} }; } } },
  } });
  const input = { enabled: true, projectScope, ownerAccountId: 'account', physicalRootIdentity: '/selected',
   partition: 'selected', urls: [], signal: lifetime.signal, otlpPort: 0 };
  let acquisition: ReturnType<typeof owner.acquireLocalCapture> | undefined;
  try {
   await Promise.race([ready.promise, running]);
   expect({ databaseOpens, checkpointReads }).toEqual({ databaseOpens: 0, checkpointReads: 0 });
   acquisition = owner.acquireLocalCapture(input);
   const capture = await Promise.race([acquisition, opening.promise.then(() => null)]);
   expect(capture?.endpoint ?? '').toMatch(/^http:\/\/127\.0\.0\.1:/);
   const store = owner.readRuntime()!.store;
   const pendingRead = expect(store.list({ worktree: 'selected', kind: 'log', limit: 1 }))
    .rejects.toMatchObject({ code: 'daemon_database_quota_exceeded' });
   await opening.promise;
   expect(databaseOpens).toBe(1);
   settled.resolve();
   await pendingRead;
   headroom = true;
   const response = await fetch(`${capture!.endpoint}/v1/logs`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: [{ timeUnixNano: '1700000000000000000', body: { stringValue: 'recovered' } }] }] }] }) });
   expect(response.status).toBe(200);
   expect(databaseOpens).toBe(2);
   expect(await owner.readRuntime()!.store.list({ worktree: 'selected', kind: 'log', limit: 1 })).toHaveLength(1);
  } finally {
   settled.resolve();
   await acquisition?.then(lease => lease.release(), () => {});
   lifetime.abort();
   await running.catch(() => {});
   fixture.close();
  }
 });

 it('drains the final live handle through a buffered SQLite write before releasing it', async () => {
  const { createCaptureBackgroundOwner } = await import('./background.js');
  const owner = createCaptureBackgroundOwner();
  const fixture = createCaptureSqliteFixture();
  for (const migration of (await import('./store/capture.js')).captureMigrations) await migration.up(fixture.db);
  const signal = new AbortController().signal;
  const lease = await owner.acquireRuntime({ signal, services: { storage: { daemon: {
   async database() { return fixture.db; },
  } } } });
  const held = fixture.holdNextCommit();
  const row = { id: 'first', worktree: 'selected', kind: 'query', source: 'wire', at: 1 } as const;
  try {
   lease.runtime.ingest.offer([row]);
   await held.entered;
   lease.runtime.ingest.offer([{ ...row, id: 'buffered' }]);
   const release = lease.release();
   held.release();
   await release;
   const reopened = await owner.acquireRuntime({ signal, services: { storage: { daemon: {
    async database() { return fixture.db; },
   } } } });
   try {
    expect((await reopened.runtime.store.list({ worktree: 'selected', kind: 'query', limit: 10 })).map(row => row.id).sort())
     .toEqual(['buffered', 'first']);
   } finally { await reopened.release(); }
  } finally { held.release(); await lease.release(); fixture.close(); }
 });
 it('binds local OTLP while an earlier capture write is held and indexes subsequent records for removal', async () => {
  const { createCaptureBackgroundOwner } = await import('./background.js');
  const owner = createCaptureBackgroundOwner();
  const fixture = createCaptureSqliteFixture();
  const lifetime = new AbortController();
  const ready = Promise.withResolvers<void>();
  const daemon: DaemonDatabaseService = { async database(_name, options) {
    for (const migration of options.migrations ?? []) await migration.up(fixture.db);
    return fixture.db;
  } };
  const settlement = owner.run({ signal: lifetime.signal, services: {
   storage: { daemon }, events: { host: { subscribe() { ready.resolve(); return { dispose() {} }; } } },
  } });
  let earlier: Awaited<ReturnType<typeof owner.acquireRuntime>> | undefined;
  let capture: ReturnType<typeof owner.acquireLocalCapture> | undefined;
  let held: ReturnType<typeof fixture.holdNextCommit> | undefined;
  try {
   await Promise.race([ready.promise, settlement]);
   earlier = await owner.acquireRuntime({ signal: lifetime.signal, services: { storage: { daemon } } });
   const { runtime } = earlier;
   held = fixture.holdNextCommit();
   runtime.ingest.offer([{ id: 'earlier', worktree: 'other', kind: 'log', source: 'otlp', at: 1 }]);
   await held.entered;
   capture = owner.acquireLocalCapture({ enabled: true, projectScope: { serverId: 'server', machineId: 'machine', projectId: 'project' },
    ownerAccountId: 'account', physicalRootIdentity: '/physical/first', partition: 'first', urls: [], signal: lifetime.signal, otlpPort: 0 });
   const bound = await Promise.race([capture, new Promise<null>(resolve => {
    // Allow actual loopback binding to finish while the transaction remains open.
    const boundary = setTimeout(() => resolve(null), 500);
    void capture!.then(() => clearTimeout(boundary), () => clearTimeout(boundary));
   })]);
   expect(bound, 'OTLP binds while SQLite commit is held').toEqual(expect.objectContaining({ endpoint: expect.stringMatching(/^http:\/\/127\.0\.0\.1:/) }));
   expect(fixture.statements.filter(sql => sql.startsWith('INSERT INTO captureWorktrees'))).toHaveLength(0);
   const exportLogs = (...messages: string[]) => fetch(`${bound!.endpoint}/v1/logs`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: messages.map(stringValue =>
     ({ timeUnixNano: '1700000000000000000', body: { stringValue } })) }] }] }) });
   const overlapping = exportLogs('while another capture write is held');
   held.release();
   expect((await overlapping).status).toBe(200);
   expect(await runtime.store.list({ worktree: 'first', limit: 10 })).toHaveLength(1);
   expect(runtime.ingest.coverage('first')).toEqual({ lostObservations: 0, reason: null });
   runtime.ingest.offer([{ id: 'next', worktree: 'other', kind: 'log', source: 'otlp', at: 2 }]);
   await runtime.ingest.settled();
   await runtime.removeWorktree('/physical/first');
   expect(await runtime.store.list({ worktree: 'first', limit: 10 })).toEqual([]);
   expect(runtime.ingest.coverage('first')).toEqual({ lostObservations: 0, reason: null });
   const indexedBefore = fixture.statements.filter(sql => sql.startsWith('INSERT INTO captureWorktrees')).length;
   const response = await exportLogs('first', 'second');
   expect(response.status).toBe(200);
   await runtime.ingest.settled();
   expect(await runtime.store.list({ worktree: 'first', limit: 10 })).toHaveLength(2);
   expect(fixture.statements.filter(sql => sql.startsWith('INSERT INTO captureWorktrees'))).toHaveLength(indexedBefore + 1);
   await runtime.removeWorktree('/physical/first');
   expect(await runtime.store.list({ worktree: 'first', limit: 10 })).toEqual([]);
   expect(await runtime.store.list({ worktree: 'other', limit: 10 })).toHaveLength(2);
   held = fixture.holdNextCommit();
   runtime.ingest.offer([{ id: 'third', worktree: 'other', kind: 'log', source: 'otlp', at: 3 }]);
   await held.entered;
   runtime.observeWire([{ kind: 'transaction', id: 'removed-before-flush', connectionId: 'wire',
    startedAt: 3, durationMs: 1, outcome: 'commit', executionIds: [] }],
   { partition: 'first', physicalRootIdentity: '/physical/first' });
   expect(runtime.ingest.coverage('first')).toEqual({ lostObservations: 0, reason: null });
   const removed = runtime.removeWorktree('/physical/first');
   held.release();
   await removed;
   expect(runtime.ingest.coverage('first')).toEqual({ lostObservations: 0, reason: null });
   runtime.ingest.offer([{ id: 'fourth', worktree: 'other', kind: 'log', source: 'otlp', at: 4 }]);
   await runtime.ingest.settled();
   expect(await runtime.store.list({ worktree: 'first', limit: 10 })).toEqual([]);
  } finally {
   held?.release();
   if (capture) await capture.then(lease => lease.release(), () => {});
   await earlier?.release();
   lifetime.abort();
   await settlement;
   fixture.close();
  }
 });

 it('stops a selected project while another project is still binding its receiver', async () => {
  const { createCaptureBackgroundOwner } = await import('./background.js');
  const owner = createCaptureBackgroundOwner();
  const fixture = createCaptureSqliteFixture();
  const lifetime = new AbortController();
  const ready = Promise.withResolvers<void>();
  const running = owner.run({ signal: lifetime.signal, services: {
   storage: { daemon: { async database(_name, options) {
    for (const migration of options.migrations ?? []) await migration.up(fixture.db);
    return fixture.db;
   } } }, events: { host: { subscribe() { ready.resolve(); return { dispose() {} }; } } },
  } });
  const projectScope = { serverId: 'home', machineId: 'machine', projectId: 'selected' };
  const input = { enabled: true, projectScope, ownerAccountId: 'account', physicalRootIdentity: '/selected',
   partition: 'selected', urls: [], signal: lifetime.signal, otlpPort: 0 };
  const releaseBind = Promise.withResolvers<void>();
  let selected: Awaited<ReturnType<typeof owner.acquireLocalCapture>> | undefined;
  let neighbor: ReturnType<typeof owner.acquireLocalCapture> | undefined;
  let stopping: Promise<void> | undefined;
  const listen = Server.prototype.listen;
  const heldListen = vi.spyOn(Server.prototype, 'listen');
  try {
   await Promise.race([ready.promise, running]);
   selected = await owner.acquireLocalCapture(input);
   expect((await fetch(`${selected.endpoint}/v1/logs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(200);
   heldListen.mockImplementationOnce(function (this: Server, ...args: unknown[]) {
    // Delay the actual socket bind, leaving the owner with a real pending acquisition.
    void releaseBind.promise.then(() => Reflect.apply(listen, this, args));
    return this;
   });
   neighbor = owner.acquireLocalCapture({ ...input, projectScope: { ...projectScope, projectId: 'neighbor' },
    physicalRootIdentity: '/neighbor', partition: 'neighbor' });
   expect(owner.readWorktreeLaunchStatus('neighbor')).toEqual({ preparing: true });
   let stopped = false;
   stopping = owner.stopProjectCapture(projectScope, input.ownerAccountId).then(() => { stopped = true; });
   await vi.waitFor(() => expect(stopped).toBe(true));
   await expect(fetch(`${selected.endpoint}/v1/logs`, { method: 'POST', body: '{}' })).rejects.toThrow();
   expect(owner.readWorktreeLaunchStatus('neighbor')).toEqual({ preparing: true });
   releaseBind.resolve();
   const other = await neighbor;
   expect((await fetch(`${other.endpoint}/v1/logs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(200);
  } finally {
   heldListen.mockRestore();
   releaseBind.resolve();
   await stopping;
   await neighbor?.then(lease => lease.release());
   await selected?.release();
   lifetime.abort();
   await running;
   fixture.close();
  }
 });

 it('registers its executable background runner through the public entrypoint', async () => {
  const entrypoint = await import('./index.js');
  expect(entrypoint).toHaveProperty('activate', expect.any(Function));
  const host = await createPluginTestkit({ manifest: entrypoint.manifest, module: entrypoint });
  try { expect(host.registration('backgroundServices', 'local-capture')).toEqual(expect.any(Function)); }
  finally { await host.dispose(); }
 });
 it('stops recording at runner retirement and forwards until the managed service releases its lease', async () => {
  expect(DATABASE_CAPTURE_PLUGIN.manifest.contributes.backgroundServices ?? []).toContainEqual(expect.objectContaining({ id: 'local-capture' }));
  const { createCaptureBackgroundOwner } = await import('./background.js');
  const owner = createCaptureBackgroundOwner();
  const sqlite = new DatabaseSync(':memory:');
  const database: DaemonDatabase = {
   async query<T extends DaemonDatabaseRow>(sql: string, values: readonly DaemonDatabaseValue[] = []) {
    // Real SQLite is the persistence boundary; the public database returns scalar rows.
    return sqlite.prepare(sql).all(...values) as unknown as readonly T[];
   },
   async execute(sql, values = []) { const result = sqlite.prepare(sql).run(...values); return { changes: Number(result.changes) }; },
   async transaction(operation) { sqlite.exec('BEGIN'); try { const result = await operation(database); sqlite.exec('COMMIT'); return result; } catch (error) { sqlite.exec('ROLLBACK'); throw error; } },
  };
  let initialized = false;
  const storage: DaemonDatabaseService = { async database(_name, options) {
   if (!initialized) { initialized = true; for (const migration of options.migrations ?? []) await migration.up(database); }
   await options.incumbentQueryFixture.run(database);
   return database;
  } };
  const lifetime = new AbortController();
  const projectScope = { serverId: 'server', machineId: 'machine', projectId: 'project' };
  const serviceLifetime = new AbortController();
  const upstream = createServer(socket => socket.on('data', bytes => socket.write(bytes)));
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const address = upstream.address();
  if (!address || typeof address === 'string') throw new Error('upstream_address_unavailable');
  const upstreamAuthority = `127.0.0.1:${address.port}`;
  const original = `postgresql://${upstreamAuthority}/db`;
  let settlement: Promise<void> | undefined;
  let production: Awaited<ReturnType<typeof owner.acquireRuntime>> | undefined;
  let client: ReturnType<typeof connect> | undefined;
  try {
   expect(owner.readRuntime()).toBeNull();
   await expect(owner.acquireLocalCapture({ enabled: true, projectScope, ownerAccountId: 'account', physicalRootIdentity: '/physical/first', partition: 'first', urls: [], signal: lifetime.signal, otlpPort: 0 }))
    .rejects.toMatchObject({ code: 'plugin_service_unavailable' });
   production = await owner.acquireRuntime({ signal: serviceLifetime.signal, services: { storage: { daemon: storage } } });
   expect(owner.readRuntime()).toBe(production.runtime);
   const ready = Promise.withResolvers<void>();
   settlement = owner.run({ signal: lifetime.signal, services: { storage: { daemon: storage }, events: { host: { subscribe() {
    ready.resolve();
    return { dispose() {} };
   } } } } });
   await Promise.race([ready.promise, settlement]);
   expect(owner.readRuntime()).toBe(production.runtime);
   let first = 0, other = 0;
   const offFirst = owner.subscribe(['first'], () => first++);
   const offOther = owner.subscribe(['other'], () => other++);
   const capture = await owner.acquireLocalCapture({ enabled: true, projectScope, ownerAccountId: 'account', physicalRootIdentity: '/physical/first', partition: 'first', urls: [{ name: 'DATABASE_URL', original,
    upstream: { host: '127.0.0.1', port: address.port }, hostSpan: { start: 'postgresql://'.length, end: 'postgresql://'.length + upstreamAuthority.length }, assignedPort: 0 }], signal: serviceLifetime.signal, otlpPort: 0 });
   const forwarded = new URL(capture.replacements.DATABASE_URL!);
   client = connect({ host: forwarded.hostname, port: Number(forwarded.port) });
   await once(client, 'connect');
   async function echo(value: string) {
    expect(client!.destroyed).toBe(false);
    const received = Promise.race([once(client!, 'data'), once(client!, 'close').then(() => { throw new Error('forwarding_closed'); })]);
    client!.write(value);
    expect((await received)[0].toString()).toBe(value);
   }
   expect(capture.endpoint).toMatch(/^http:\/\/127\.0\.0\.1:/);
   const response = await fetch(`${capture.endpoint}/v1/logs`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: [{ timeUnixNano: '1700000000000000000', body: { stringValue: 'captured' } }] }] }] }) });
   expect(response.status).toBe(200);
   await owner.readRuntime()?.ingest.settled();
   expect(first).toBe(1);
   expect(other).toBe(0);
   await owner.stopProjectCapture({ ...projectScope, projectId: 'other' }, 'account');
   await owner.stopProjectCapture(projectScope, 'another-account');
   expect((await fetch(`${capture.endpoint}/v1/logs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(200);
   await owner.stopProjectCapture(projectScope, 'account');
   await expect(fetch(`${capture.endpoint}/v1/logs`, { method: 'POST', body: '{}' })).rejects.toThrow();
   await echo('disabled-recording');
   lifetime.abort();
   await settlement;
   expect(owner.readRuntime()).toBe(production.runtime);
   const secondProduction = await owner.acquireRuntime({ signal: serviceLifetime.signal, services: { storage: { daemon: storage } } });
   expect(secondProduction.runtime).toBe(production.runtime);
   await secondProduction.release();
   await expect(owner.acquireLocalCapture({ enabled: true, projectScope, ownerAccountId: 'account', physicalRootIdentity: '/physical/first', partition: 'first', urls: [], signal: serviceLifetime.signal }))
    .rejects.toMatchObject({ code: 'plugin_service_unavailable' });
   await expect(fetch(`${capture.endpoint}/v1/logs`, { method: 'POST', body: '{}' })).rejects.toThrow();
   await echo('after-retirement');
   const closed = once(client, 'close');
   await capture.release();
   await closed;
   offFirst(); offOther();
  } finally { serviceLifetime.abort(); lifetime.abort(); client?.destroy(); await settlement; await production?.release(); await new Promise<void>(resolve => upstream.close(() => resolve())); sqlite.close(); }
 });
});

it('clears Analytics without allocating absent storage and keeps a populated neighbor', async () => {
    const { createCaptureBackgroundOwner } = await import('./background.js');
    const fixture = createCaptureSqliteFixture();
    let exists = false;
    let canAllocate = false;
    const daemon: DaemonDatabaseService = {
        async databaseExists() { return exists; },
        async database(_name, options) {
            if (!exists) {
                if (!canAllocate) throw new PluginError({ code: 'daemon_database_quota_exceeded' });
                for (const migration of options.migrations ?? []) await migration.up(fixture.db);
                exists = true;
            }
            return fixture.db;
        },
    };
    vi.stubEnv('HAPPIER_TELEMETRY_ANALYTICS_CLICKHOUSE_URL', '');
    try {
        const owner = createCaptureBackgroundOwner();
        const context = { signal: new AbortController().signal, services: { storage: { daemon } } };
        const analytics = () => owner.analyticsStore(context);
        await expect(analytics().clear('environment:shop')).resolves.toBeUndefined();
        expect(exists).toBe(false);

        canAllocate = true;
        await analytics().ingest('environment:shop', [{ id: 'buy', at: 1, name: 'buy' }]);
        await analytics().ingest('environment:neighbor', [{ id: 'visit', at: 2, name: 'visit' }]);
        canAllocate = false;
        await analytics().clear('environment:shop');
        await expect(analytics().lastSampleAt('environment:shop')).resolves.toBeNull();
        await expect(analytics().lastSampleAt('environment:neighbor')).resolves.toBe(2);
    } finally { fixture.close(); vi.unstubAllEnvs(); }
});

it('selects ClickHouse from runtime configuration and uses SQLite by default', async () => {
    const { createCaptureBackgroundOwner } = await import('./background.js');
    let sampleAt: number | null = 123;
    const fetch: typeof globalThis.fetch = async (input, init) => {
        const statement = typeof init?.body === 'string' ? init.body.trimStart() : '';
        const partition = new URL(String(input)).searchParams.get('param_partition');
        if (statement.startsWith('SELECT') && partition === 'p' && sampleAt !== null) {
            return new Response(`${JSON.stringify({ at: sampleAt })}\n`);
        }
        if (statement.startsWith('ALTER TABLE analytics_events DELETE WHERE partition = {partition:String}') && partition === 'p') {
            sampleAt = null;
        }
        return new Response();
    };
    const database = vi.fn().mockRejectedValue(new Error('SQLite selected'));
    const context = { signal: new AbortController().signal, services: { storage: { daemon: { database, async databaseExists() { return false; } } } } };
    vi.stubGlobal('fetch', fetch);
    try {
        vi.stubEnv('HAPPIER_TELEMETRY_ANALYTICS_CLICKHOUSE_URL', 'http://example.test:8123/');
        const configured = createCaptureBackgroundOwner().analyticsStore(context);
        await expect(configured.lastSampleAt('p')).resolves.toBe(123);
        await configured.clear('p');
        await expect(configured.lastSampleAt('p')).resolves.toBeNull();
        expect(database).not.toHaveBeenCalled();
        vi.stubEnv('HAPPIER_TELEMETRY_ANALYTICS_CLICKHOUSE_URL', '');
        const defaultStore = createCaptureBackgroundOwner().analyticsStore(context);
        await expect(defaultStore.lastSampleAt('p')).rejects.toThrow('SQLite selected');
        expect(database).toHaveBeenCalledOnce();
    } finally { vi.unstubAllEnvs(); vi.unstubAllGlobals(); }
});
