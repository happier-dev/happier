import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createConnection, createServer } from 'node:net';
import { describe, expect, it } from 'vitest';
import { createCanonicalJsonSigningInput, type PluginServiceLaunchEnvironmentInputV1 } from '@happier-dev/plugin-sdk';
import { projectAutomationDatabaseFindingSubjectV1 } from '@happier-dev/plugin-sdk/events';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { WorktreePortsUnavailableV1Schema } from '@happier-dev/protocol/workspaces/projectSetup/worktreePortsV1';
import { createPostgresqlObservationNormalizer } from '@happier-dev/databases/postgresql';
import { DATABASE_EXECUTION_ID_ATTRIBUTE } from './analysis/executionIdentity.js';
import { createLocalCaptureContribution } from './contribution.js';
import { bindLocalCapture } from './launch.js';
import { createCaptureRuntime } from './runtime.js';
import { captureMigrations } from './store/capture.js';
import { createDatabaseFindingPublisher, selectWorktreeFindingSubjects } from './telemetry/databaseFindings.js';
import { createCaptureSqliteFixture } from './testing/sqlite.js';

function input(environment: Record<string, string>): PluginServiceLaunchEnvironmentInputV1 {
 return { workspace: { id: 'worktree', serverId: 'server', machineId: 'machine', rootPath: '/project' }, project: { serverId: 'server', projectId: 'project' },
  serviceId: 'api', requester: { accountId: 'account', installationId: 'install' }, physicalRootIdentity: '/physical/project', executionPlacement: { mode: 'native', machineId: 'machine' }, assignedPorts: {},
  async readAccountKv() { return { version: 1, value: true }; },
  async readEnvironment() { return { projectedEnvironment: environment, provenance: {} }; } };
}
async function listener() {
 const server = createServer(socket => socket.pipe(socket)); server.listen(0, '127.0.0.1'); await once(server, 'listening');
 const address = server.address(); if (!address || typeof address === 'string') throw new Error('No listener address');
 return { port: address.port, close: () => new Promise<void>(resolve => server.close(() => resolve())) };
}
describe('local capture SDK launch contribution', () => {
 it('reads no private environment or listener assignments while off, and rejects another execution machine before reading', async () => {
  const unexpected = () => { throw new Error('Unexpected private environment or listener access'); };
  const original = { ...input({}), readEnvironment: unexpected, requestListenerPorts: unexpected };
  const on = createLocalCaptureContribution({ environmentNames: ['DATABASE_URL'], acquireLocalCapture: unexpected });
  expect(await on.prepare({ ...original, readAccountKv: async () => ({ version: 1, value: false }) })).toEqual({ kind: 'unchanged' });
  const warning = { kind: 'unavailable', code: 'service_launch_environment_unavailable',
   diagnostic: { code: 'requester_account_material_unavailable' } };
  await expect(on.prepare({ ...original, readAccountKv: undefined })).resolves.toMatchObject(warning);
  await expect(on.prepare({ ...original, readAccountKv: async () => { throw new PluginError({ code: 'requester_account_material_unavailable' }); } }))
   .resolves.toMatchObject(warning);
  await expect(on.prepare({ ...original, readAccountKv: async () => { throw new Error('read failed'); } }))
   .resolves.toMatchObject(warning);
  // A launch with no admitted requester has no owner, so nothing is recorded for anyone.
  expect(await on.prepare({ ...original, requester: undefined })).toEqual({ kind: 'unchanged' });
  expect(await on.prepare({ ...original, executionPlacement: { mode: 'spawn', machineId: 'remote' } })).toMatchObject({ kind: 'unavailable', code: 'service_launch_environment_unavailable', reason: 'unsupported_execution_placement' });
 });
 it('refuses Capture before reading or allocating for a native launch without host loopback', async () => {
  const unexpected = () => { throw new Error('Unexpected private environment or listener access'); };
  const contribution = createLocalCaptureContribution({ environmentNames: ['DATABASE_URL'], acquireLocalCapture: unexpected });
  const executionPlacement = { mode: 'native', machineId: 'machine', hostLoopback: 'unverified' } as const;
  await expect(contribution.prepare({ ...input({}), executionPlacement, readEnvironment: unexpected, requestListenerPorts: unexpected }))
   .resolves.toMatchObject({ kind: 'unavailable', code: 'service_launch_environment_unavailable',
    reason: 'unsupported_execution_placement', diagnostic: { code: 'unsupported_execution_placement' } });
 });
 it('binds one B-assigned listener per database variable, preserves authored OTLP and releases real sockets', async () => {
  const f = createCaptureSqliteFixture();
  for (const migration of captureMigrations) await migration.up(f.db);
  const runtime = await createCaptureRuntime({ database: f.db, normalizeStatement: createPostgresqlObservationNormalizer(), publish: () => {} });
  const upstream = await listener(), slot = await listener(); await slot.close();
  const first = `postgres://u:p%40ss@127.0.0.1:${upstream.port}/db?sslmode=prefer#fragment`;
  const second = `postgres://other:encoded%2F@127.0.0.1:${upstream.port}/other`;
  const environment = { DATABASE_URL: first, READ_URL: second, OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'https://collector/v1/traces', OTEL_SERVICE_NAME: 'authored', OTEL_RESOURCE_ATTRIBUTES: 'team=local' };
  let reads = 0; const demands: string[][] = [], partitions: string[] = [];
  const contribution = createLocalCaptureContribution({ environmentNames: ['DATABASE_URL', 'READ_URL'],
   acquireLocalCapture: options => { partitions.push(options.partition); return bindLocalCapture({ ...options, runtime }); } });
  const result = await contribution.prepare({ ...input(environment), async readEnvironment() { reads++; return { projectedEnvironment: environment, provenance: {} }; },
   async requestListenerPorts(keys) { demands.push([...keys]); return { kind: 'ready', assignment: { ports: [], listenerPorts: Object.fromEntries(keys.map(key => [key, slot.port])) } }; } });
  try {
   expect(result.kind).toBe('replace'); if (result.kind !== 'replace') throw new Error('Expected local capture binding');
   expect(reads).toBe(1);
   expect(demands).toEqual([[expect.any(String), expect.any(String)]]);
   expect(new Set(demands[0]).size).toBe(2);
   expect(JSON.stringify(demands)).not.toMatch(/p%40ss|encoded|other/);
   expect(partitions).toEqual([JSON.stringify(['account', 'server', 'machine', 'project', 'worktree'])]);
   expect(result.replacements).toEqual({ DATABASE_URL: first.replace(`127.0.0.1:${upstream.port}`, `127.0.0.1:${slot.port}`), READ_URL: second.replace(`127.0.0.1:${upstream.port}`, `127.0.0.1:${slot.port}`) });
   expect(result.defaults).toEqual({});
   const client = createConnection(slot.port, '127.0.0.1'); await once(client, 'connect'); const response = once(client, 'data'); client.write('relay-ok'); expect((await response)[0].toString()).toBe('relay-ok'); client.destroy();
  } finally { if (result.kind === 'replace') await result.release(); await upstream.close(); f.close(); }
 });
 it('gives each of two services sharing one database its own queries', async () => {
  const f = createCaptureSqliteFixture();
  for (const migration of captureMigrations) await migration.up(f.db);
  const runtime = await createCaptureRuntime({ database: f.db, normalizeStatement: createPostgresqlObservationNormalizer(), publish: () => {} });
  // A PostgreSQL stand-in: it completes every simple query, which is all the wire capture needs to observe it.
  const upstream = createServer(socket => {
   let buffered = Buffer.alloc(0);
   socket.on('data', chunk => {
    buffered = Buffer.concat([buffered, chunk]);
    if (buffered.at(-1) === 0 && buffered.includes('SELECT id FROM ')) socket.write(Buffer.from('430000000d53454c4543542031005a0000000549', 'hex'));
   });
  });
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  const upstreamPort = (upstream.address() as { port: number }).port;
  // The host's Worktree port owner: one stable listener per demanded key, a distinct one per distinct key.
  const spare = [await listener(), await listener(), await listener(), await listener()];
  await Promise.all(spare.map(socket => socket.close()));
  const assigned = new Map<string, number>();
  const assign = (keys: readonly string[]) => Object.fromEntries(keys.map(key => {
   if (!assigned.has(key)) assigned.set(key, spare[assigned.size]!.port);
   return [key, assigned.get(key)!];
  }));
  const member = (serviceId: string) => ({ kind: 'worktree', accountId: 'account', installationId: 'install', projectKey: 'project',
   workspace: { serverId: 'server', machineId: 'machine', workspaceId: 'worktree', rootPath: '/project' },
   source: { kind: 'service', serviceId, variable: 'DATABASE_URL' } }) as const;
  const environment = { DATABASE_URL: `postgres://user@127.0.0.1:${upstreamPort}/shared` };
  const contribution = createLocalCaptureContribution({ environmentNames: ['DATABASE_URL'],
   acquireLocalCapture: options => bindLocalCapture({ ...options, runtime }) });
  const start = (serviceId: string) => contribution.prepare({ ...input(environment), serviceId,
   async requestListenerPorts(keys) { return { kind: 'ready', assignment: { ports: [], listenerPorts: assign(keys) } }; },
   async readWorktreeDatabaseMembers() { return [member(serviceId)]; } });
  const results = [await start('web'), await start('worker')];
  try {
   const urls = results.map(result => {
    if (result.kind !== 'replace') throw new Error('Expected a capture binding');
    return new URL(result.replacements.DATABASE_URL!);
   });
   const query = async (url: URL, table: string) => {
    const socket = createConnection(Number(url.port), '127.0.0.1');
    try {
     await once(socket, 'connect');
     const parameters = Buffer.from('user\0user\0database\0shared\0\0');
     const startup = Buffer.alloc(8);
     startup.writeInt32BE(startup.length + parameters.length); startup.writeInt32BE(196608, 4);
     const text = Buffer.from(`SELECT id FROM ${table}\0`);
     const header = Buffer.alloc(5); header.write('Q'); header.writeInt32BE(text.length + 4, 1);
     const response = once(socket, 'data');
     socket.write(Buffer.concat([startup, parameters, header, text]));
     await response;
     await runtime.ingest.settled();
    } finally { socket.destroy(); }
   };
   await query(urls[0]!, 'web_items');
   await query(urls[1]!, 'worker_items');
   const read = async (serviceId: string) => (await runtime.store.list({
    worktree: JSON.stringify(['account', 'server', 'machine', 'project', 'worktree']), kind: 'query', limit: 10, databaseMember: member(serviceId),
   })).map(item => item.shape);
   expect(await read('web')).toEqual(['select id from web_items']);
   expect(await read('worker')).toEqual(['select id from worker_items']);
  } finally {
   for (const result of results) if (result.kind === 'replace') await result.release();
   await new Promise<void>(resolve => upstream.close(() => resolve()));
   f.close();
  }
 });
  it.each<{ offered: Record<string, string>; reason: string }>([
  { offered: { READ_URL: 'postgres://remote.example/db', OTEL_EXPORTER_OTLP_ENDPOINT: 'https://collector.example' }, reason: 'unsupported_loopback_authority' },
  { offered: { OTEL_EXPORTER_OTLP_PROTOCOL: 'grpc' }, reason: 'unsupported_otlp_transport' },
 ])('relays the eligible database when $reason prevents another capture path', async ({ offered, reason }) => {
  const f = createCaptureSqliteFixture();
  const upstream = await listener(), slot = await listener();
  await slot.close();
  let release: (() => Promise<void>) | undefined;
  try {
   for (const migration of captureMigrations) await migration.up(f.db);
   const runtime = await createCaptureRuntime({ database: f.db, normalizeStatement: createPostgresqlObservationNormalizer(), publish: () => {} });
   const contribution = createLocalCaptureContribution({ environmentNames: ['READ_URL', 'DATABASE_URL'],
    acquireLocalCapture: options => bindLocalCapture({ ...options, runtime }) });
   const result = await contribution.prepare({
    ...input({ DATABASE_URL: `postgres://127.0.0.1:${upstream.port}/db`, ...offered }),
    async requestListenerPorts(keys) {
     expect(keys).toHaveLength(1);
     return { kind: 'ready', assignment: { ports: [], listenerPorts: { [keys[0]!]: slot.port } } };
    },
   });
   if (result.kind === 'replace') release = result.release;
   expect(result).toMatchObject({ kind: 'replace', defaults: {}, warning: { reason } });
   if (result.kind !== 'replace') throw new Error('Expected the eligible database to be forwarded');
   expect(result.replacements).toEqual({ DATABASE_URL: `postgres://127.0.0.1:${slot.port}/db` });
   const client = createConnection(slot.port, '127.0.0.1');
   try {
    await once(client, 'connect');
    const response = once(client, 'data');
    client.write('relay-ok');
    expect((await response)[0].toString()).toBe('relay-ok');
   } finally { client.destroy(); }
  } finally { await release?.(); await upstream.close(); f.close(); }
 });
 it('preserves original values on bind and port-owner failures with their native reason', async () => {
  const f = createCaptureSqliteFixture();
  for (const migration of captureMigrations) await migration.up(f.db);
  const runtime = await createCaptureRuntime({ database: f.db, normalizeStatement: createPostgresqlObservationNormalizer(), publish: () => {} });
  const occupied = await listener();
  const contribution = createLocalCaptureContribution({ environmentNames: ['DATABASE_URL'], acquireLocalCapture: options => bindLocalCapture({ ...options, runtime }) });
  const original = input({ DATABASE_URL: 'postgres://localhost/db', OTEL_EXPORTER_OTLP_ENDPOINT: 'https://collector' });
  try {
   expect(await contribution.prepare({ ...original, async requestListenerPorts(keys) { return { kind: 'ready', assignment: { ports: [], listenerPorts: Object.fromEntries(keys.map(key => [key, occupied.port])) } }; } })).toMatchObject({
    kind: 'unavailable', reason: 'EADDRINUSE', diagnostic: {
     code: 'EADDRINUSE', message: expect.stringContaining('listener port is already in use'),
    },
   });
   expect(await contribution.prepare({ ...original, async requestListenerPorts() { return { kind: 'unavailable', code: 'project_worktree_ports_unavailable', reason: 'port_selection_failed' }; } })).toMatchObject({ kind: 'unavailable', code: 'service_launch_environment_unavailable', reason: 'port_selection_failed', diagnostic: { code: 'port_selection_failed' } });
  } finally { await occupied.close(); f.close(); }
 });
 describe('names each known Capture setup failure and keeps one generic notice for an unknown throw', () => {
  const generic = "Capture isn't available: capture setup could not be completed.";
  const ready = async (keys: readonly string[]) => ({ kind: 'ready' as const,
   assignment: { ports: [], listenerPorts: Object.fromEntries(keys.map(key => [key, 41000])) } });
  const environment = { DATABASE_URL: 'postgres://localhost/db' };
  const acquireThrowing = (error: unknown) => createLocalCaptureContribution({ environmentNames: ['DATABASE_URL'],
   acquireLocalCapture: async () => { throw error; } });
  it.each(['plugin_service_unavailable', 'daemon_database_quota_exceeded'])('carries the %s code and its own text when acquiring Capture is refused', async code => {
   const result = await acquireThrowing(Object.assign(new Error('private detail'), { code })).prepare({ ...input(environment), requestListenerPorts: ready });
   expect(result).toMatchObject({ kind: 'unavailable', reason: code, diagnostic: { code, message: expect.stringContaining("Capture isn't available") } });
   if (result.kind !== 'unavailable') throw new Error('Expected an unavailable Capture result');
   expect(result.diagnostic?.message).not.toBe(generic);
   expect(JSON.stringify(result.diagnostic)).not.toContain('private detail');
  });
  // The port owner's own closed reason list, so an added reason without a named cause fails here as well as in the compiler.
  it.each(WorktreePortsUnavailableV1Schema.shape.reason.options)(
   'carries the port owner reason %s', async reason => {
    const result = await acquireThrowing(new Error('unused')).prepare({ ...input(environment),
     async requestListenerPorts() { return { kind: 'unavailable', code: 'project_worktree_ports_unavailable', reason }; } });
    if (result.kind !== 'unavailable') throw new Error('Expected an unavailable Capture result');
    expect(result.diagnostic).toMatchObject({ code: reason });
    expect(result.diagnostic?.message).not.toBe(generic);
  });
  it.each([
   ['unsupported_database_url', 'mysql://localhost/db'], ['unsupported_loopback_authority', 'postgres://db.example/db'],
   ['tls_required', 'postgres://localhost/db?sslmode=verify-ca&sslrootcert=/ca.pem'], ['host_override', 'postgres://localhost/db?hostaddr=127.0.0.1'],
  ])('names why a database that Capture cannot relay is not captured: %s', async (reason, url) => {
   const unexpected = () => { throw new Error('Unexpected listener request'); };
   const result = await createLocalCaptureContribution({ environmentNames: ['DATABASE_URL'], acquireLocalCapture: unexpected })
    .prepare({ ...input({ DATABASE_URL: url, OTEL_EXPORTER_OTLP_ENDPOINT: 'https://collector' }), requestListenerPorts: unexpected });
   if (result.kind !== 'unavailable') throw new Error('Expected an unavailable Capture result');
   expect(result.diagnostic).toMatchObject({ code: reason });
   expect(result.diagnostic?.message).not.toBe(generic);
  });
  it.each([new Error('codeless failure with a postgres://user:secret@host/db detail'), Object.assign(new Error('x'), { code: 'ECONNRESET' })])(
   'keeps the single generic code and text for a throw whose code is not a known cause', async error => {
    const result = await acquireThrowing(error).prepare({ ...input(environment), requestListenerPorts: ready });
    expect(result).toMatchObject({ kind: 'unavailable', diagnostic: { code: 'telemetry_capture_unavailable', message: generic } });
    expect(JSON.stringify(result)).not.toContain('secret');
  });
 });
 it('keeps PostgreSQL forwarding with a typed warning when the OTLP listener cannot bind', async () => {
  const f = createCaptureSqliteFixture();
  for (const migration of captureMigrations) await migration.up(f.db);
  const runtime = await createCaptureRuntime({ database: f.db, normalizeStatement: createPostgresqlObservationNormalizer(), publish: () => {} });
  const upstream = await listener();
  const slot = await listener();
  const occupied = await listener();
  await slot.close();
  const contribution = createLocalCaptureContribution({ environmentNames: ['DATABASE_URL'],
   acquireLocalCapture: options => bindLocalCapture({ ...options, runtime }) });
  const rebound = createServer();
  let release: (() => Promise<void>) | undefined;
  try {
   const result = await contribution.prepare({ ...input({ DATABASE_URL: `postgres://127.0.0.1:${upstream.port}/db` }),
    async requestListenerPorts(keys) {
     return { kind: 'ready', assignment: { ports: [], listenerPorts: Object.fromEntries(keys.map(key =>
      [key, key.startsWith('["otlp"') ? occupied.port : slot.port])) } };
    } });
   expect(result.kind).toBe('replace');
   if (result.kind !== 'replace') throw new Error('Expected the working PostgreSQL listener');
   release = result.release;
   expect(result).toMatchObject({ replacements: { DATABASE_URL: `postgres://127.0.0.1:${slot.port}/db` },
    defaults: {}, warning: { kind: 'unavailable', code: 'service_launch_environment_unavailable', reason: 'EADDRINUSE' } });
   const client = createConnection(slot.port, '127.0.0.1');
   try {
    await once(client, 'connect');
    const response = once(client, 'data');
    client.write('relay-ok');
    expect((await response)[0].toString()).toBe('relay-ok');
   } finally { client.destroy(); }
   await release();
   rebound.listen(slot.port, '127.0.0.1');
   await once(rebound, 'listening');
  } finally {
   if (rebound.listening) await new Promise<void>(resolve => rebound.close(() => resolve()));
   await release?.();
   await occupied.close();
   await upstream.close();
   f.close();
  }
 });
 it('gives two people running the same service in one folder listeners of their own', async () => {
  const f = createCaptureSqliteFixture();
  for (const migration of captureMigrations) await migration.up(f.db);
  const runtime = await createCaptureRuntime({ database: f.db, normalizeStatement: createPostgresqlObservationNormalizer(), publish: () => {} });
  const upstream = await listener();
  const contribution = createLocalCaptureContribution({ environmentNames: ['DATABASE_URL'],
   acquireLocalCapture: options => bindLocalCapture({ ...options, runtime }) });
  // The folder saves one port per listener key, whoever asks for it.
  const saved: Record<string, number> = {};
  const launch = (accountId: string) => contribution.prepare({
   ...input({ DATABASE_URL: `postgres://127.0.0.1:${upstream.port}/db` }), requester: { accountId, installationId: 'install' },
   async requestListenerPorts(keys) {
    for (const key of keys) if (saved[key] === undefined) {
     const free = await listener(); await free.close();
     saved[key] = free.port;
    }
    return { kind: 'ready', assignment: { ports: [], listenerPorts: { ...saved } } };
   } });
  const results: Awaited<ReturnType<typeof launch>>[] = [];
  try {
   results.push(await launch('first'), await launch('second'));
   const addresses = results.flatMap(result => {
    if (result.kind !== 'replace') throw new Error('Expected both launches to be captured');
    expect(result.warning).toBeUndefined();
    return [result.defaults?.OTEL_EXPORTER_OTLP_ENDPOINT, result.replacements?.DATABASE_URL];
   });
   expect(addresses).not.toContain(undefined);
   expect(new Set(addresses).size).toBe(4);
  } finally {
   for (const result of results) if (result.kind === 'replace') await result.release();
   await upstream.close();
   f.close();
  }
 });
 it.each<{
  scenario: string;
  environment: Record<string, string>;
  serviceName?: string;
  defaults: Record<string, string>;
  replacements: Record<string, string>;
 }>([
  {
   scenario: 'the declared service name and authored attributes',
   environment: { OTEL_RESOURCE_ATTRIBUTES: 'team=local, label=a%2Cb%3Dc,happier.worktree.id.previous=old' },
   serviceName: 'web',
   defaults: { OTEL_SERVICE_NAME: 'web' },
   replacements: { OTEL_RESOURCE_ATTRIBUTES: 'team=local, label=a%2Cb%3Dc,happier.worktree.id.previous=old,happier.worktree.id=worktree' },
  },
  {
   scenario: 'authored service name and worktree ID',
   environment: { OTEL_SERVICE_NAME: 'custom', OTEL_RESOURCE_ATTRIBUTES: 'team=local, happier.worktree.id =custom-id' },
   serviceName: 'web', defaults: {}, replacements: {},
  },
  {
   scenario: 'no declared service label or resource attributes',
   environment: {}, serviceName: undefined,
   defaults: { OTEL_SERVICE_NAME: 'project', OTEL_RESOURCE_ATTRIBUTES: 'happier.worktree.id=worktree' },
   replacements: {},
  },
  {
   scenario: 'empty authored resource attributes',
   environment: { OTEL_RESOURCE_ATTRIBUTES: '' }, serviceName: 'web',
   defaults: { OTEL_SERVICE_NAME: 'web' },
   replacements: { OTEL_RESOURCE_ATTRIBUTES: 'happier.worktree.id=worktree' },
  },
 ])('opens the Worktree OTLP listener with $scenario', async ({ environment, serviceName, defaults, replacements }) => {
  const f = createCaptureSqliteFixture();
  for (const migration of captureMigrations) await migration.up(f.db);
  const runtime = await createCaptureRuntime({ database: f.db, normalizeStatement: createPostgresqlObservationNormalizer(), publish: () => {} });
  const slot = await listener(); await slot.close();
  const contribution = createLocalCaptureContribution({ environmentNames: ['DATABASE_URL'], acquireLocalCapture: options => bindLocalCapture({ ...options, runtime }) });
  const supplied = { ...input(environment), serviceName };
  const result = await contribution.prepare({ ...supplied,
   async requestListenerPorts(keys) { expect(keys).toHaveLength(1); return { kind: 'ready', assignment: { ports: [], listenerPorts: Object.fromEntries(keys.map(key => [key, slot.port])) } }; } });
  try {
   expect(result.kind).toBe('replace'); if (result.kind !== 'replace') throw new Error('Expected OTLP listener');
   expect.soft(result.defaults).toEqual({ OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${slot.port}`, OTEL_EXPORTER_OTLP_PROTOCOL: 'http/protobuf', ...defaults });
   expect(result.replacements).toEqual(replacements);
   expect((await fetch(`${result.defaults!.OTEL_EXPORTER_OTLP_ENDPOINT}/v1/traces`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(200);
  } finally { if (result.kind === 'replace') await result.release(); f.close(); }
 });
 it.each([true, false])('opens and records while finding admission is held, then honors its decision (%s)', async allowed => {
  const f = createCaptureSqliteFixture();
  const upstream = await listener(), postgres = await listener(), otlp = await listener();
  await postgres.close();
  await otlp.close();
  const admissionStarted = Promise.withResolvers<void>();
  const admissionReply = Promise.withResolvers<boolean>();
  const member = { kind: 'worktree', accountId: 'account', installationId: 'install', projectKey: 'project',
   workspace: { serverId: 'server', machineId: 'machine', workspaceId: 'worktree', rootPath: '/project' },
   source: { kind: 'service', serviceId: 'api', variable: 'DATABASE_URL' } } as const;
  const sourceScope = { serverId: member.workspace.serverId, machineId: member.workspace.machineId };
  const source = { kind: 'worktree', ...sourceScope, projectId: member.projectKey, workspaceId: member.workspace.workspaceId } as const;
  const partition = JSON.stringify([member.accountId, source.serverId, source.machineId, source.projectId, source.workspaceId]);
  const admissions: unknown[] = [];
  const events: unknown[] = [];
  let publication: Promise<void> | undefined;
  let preparing: ReturnType<ReturnType<typeof createLocalCaptureContribution>['prepare']> | undefined;
  try {
   for (const migration of captureMigrations) await migration.up(f.db);
   const runtime = await createCaptureRuntime({ database: f.db, normalizeStatement: createPostgresqlObservationNormalizer(), publish: () => {} });
   const publish = createDatabaseFindingPublisher(runtime, { signal: new AbortController().signal,
    services: { logger: { warn() {} }, events: { plugin: {
     async emit(_id, payload) { events.push(payload); return { status: 'admitted', sequence: events.length, subscriberCount: 1 }; },
     subscribe() { throw new Error('Finding publication does not subscribe'); },
    } } },
   });
   const contribution = createLocalCaptureContribution({ environmentNames: ['DATABASE_URL'],
    acquireLocalCapture: options => bindLocalCapture({ ...options, runtime,
     onWorktreeTracesCommitted(traceIds, subjects) {
      publication = publish({ source, sourceScope, partition, traceIds,
       selectSubjects: trace => selectWorktreeFindingSubjects(trace, subjects) });
     },
    }) });
   preparing = contribution.prepare({
    ...input({ DATABASE_URL: `postgres://127.0.0.1:${upstream.port}/db` }),
    async requestListenerPorts(keys) {
     return { kind: 'ready', assignment: { ports: [], listenerPorts: Object.fromEntries(keys.map(key =>
      [key, key.startsWith('["otlp"') ? otlp.port : postgres.port])) } };
    },
    async readWorktreeDatabaseMembers() { return [member]; },
    async admitWorktreeDatabaseAutomation(target) {
     admissions.push(target);
     admissionStarted.resolve();
     return admissionReply.promise;
    },
   });
   const result = await Promise.race([preparing, admissionStarted.promise.then(() => ({ kind: 'waiting-for-admission' as const }))]);
   expect(result.kind).toBe('replace');
   if (result.kind !== 'replace') return;
   expect(result.replacements.DATABASE_URL).toBe(`postgres://127.0.0.1:${postgres.port}/db`);
   const requestSpan = '0123456789abcdef';
   const startedAt = Date.now();
   const at = BigInt(startedAt) * 1_000_000n;
   const request = (traceId: string) => fetch(`${result.defaults?.OTEL_EXPORTER_OTLP_ENDPOINT}/v1/traces`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: [{
     traceId, spanId: requestSpan, kind: 2, name: 'GET /orders',
     startTimeUnixNano: at.toString(), endTimeUnixNano: (at + 1_000_000n).toString(),
    }] }] }] }),
   });
   const healthyTrace = '0123456789abcdef0123456789abcdef';
   expect((await request(healthyTrace)).status).toBe(200);
   await publication;
   expect(await runtime.store.list({ worktree: partition, traceId: healthyTrace, limit: 10 }))
    .toEqual([expect.objectContaining({ kind: 'span', traceId: healthyTrace })]);
   expect(admissions).toEqual([]);

   // Feed two observed executions into the wire ingestion boundary, then export their parent over the bound socket.
   const traceId = '1123456789abcdef0123456789abcdef';
   runtime.observeWire([1, 2].map(value => ({
    kind: 'execution', id: `wire-${value}`, connectionId: 'postgres', protocol: 'simple', role: 'query',
    rawSql: `SELECT name FROM orders WHERE id = ${value} /*traceparent='00-${traceId}-${requestSpan}-01',${DATABASE_EXECUTION_ID_ATTRIBUTE}='${randomUUID()}'*/`,
    startedAt, durationMs: 1, outcome: 'success', parameters: [], statementIndex: 0,
   })), { partition, physicalRootIdentity: '/physical/project' }, createCanonicalJsonSigningInput(member));
   await runtime.ingest.settled();
   expect((await request(traceId)).status).toBe(200);
   expect(await Promise.race([admissionStarted.promise.then(() => 'held'), publication?.then(() => 'settled') ?? 'missing']))
    .toBe('held');
   expect(admissions).toEqual([member]);
   expect(events).toEqual([]);
   admissionReply.resolve(allowed);
   await publication;
   expect(events).toEqual(allowed ? [expect.objectContaining({
    subject: projectAutomationDatabaseFindingSubjectV1(source.serverId, member),
    observation: expect.objectContaining({ kind: 'suspected_n_plus_one', sourceScope }),
   })] : []);
  } finally {
   admissionReply.resolve(false);
   await publication;
   const result = await preparing;
   if (result?.kind === 'replace') await result.release();
   await upstream.close();
   f.close();
  }
 });
 it('leaves explicit non-HTTP OTLP transport unchanged before requesting or binding a local listener', async () => {
  const unexpected = () => { throw new Error('Unsupported transport requested local capture'); };
  const contribution = createLocalCaptureContribution({ environmentNames: ['DATABASE_URL'], acquireLocalCapture: unexpected });
  for (const name of ['OTEL_EXPORTER_OTLP_PROTOCOL', 'OTEL_EXPORTER_OTLP_TRACES_PROTOCOL', 'OTEL_EXPORTER_OTLP_LOGS_PROTOCOL']) {
   expect(await contribution.prepare(input({ [name]: 'grpc' }))).toMatchObject({ kind: 'unavailable', code: 'service_launch_environment_unavailable', reason: 'unsupported_otlp_transport' });
  }
 });
});
