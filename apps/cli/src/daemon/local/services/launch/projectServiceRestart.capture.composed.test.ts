import { once } from 'node:events';
import { createServer, type Server } from 'node:net';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { createLocalCaptureContribution } from '../../../../../../../packages/plugins/telemetry/src/contribution';
import { bindLocalCapture } from '../../../../../../../packages/plugins/telemetry/src/launch';
import { createCaptureRuntime } from '../../../../../../../packages/plugins/telemetry/src/runtime';
import { captureMigrations } from '../../../../../../../packages/plugins/telemetry/src/store/capture';
import { createCaptureSqliteFixture } from '../../../../../../../packages/plugins/telemetry/src/testing/sqlite';
import { createPostgresqlObservationNormalizer } from '@happier-dev/databases/postgresql';
import { LOCAL_SERVICE_LAUNCH_LISTENERS_LOST_CODE_V1, LocalServiceLauncherSnapshotV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { createManagedServicesOwner } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import { createManagedServiceProcessSupervisorHost } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';
import { prepareProjectLaunchEnvironment } from '@/workspaces/projectSetup/projectLaunchEnvironment';
import { createLocalServiceInventoryRegistry } from '../inventory/registry';
import { createLocalServicePreviewRegistry } from '../preview/registry';
import { createLocalServiceLauncherFeed } from './feed';

const serviceChildren = vi.hoisted(() => [] as ChildProcess[]);
// Keep real process execution. Retain the output supervisor handle so the old daemon's readers can close.
vi.mock('node:child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:child_process')>();
  return {
    ...original,
    spawn: (...args: Parameters<typeof original.spawn>) => {
      const child = original.spawn(...args);
      if (args[1]?.some((arg) => arg.includes('SERVICE_RESTART_IO')))
        serviceChildren.push(child);
      return child;
    },
  };
});

// The service is a real process that calls its database through DATABASE_URL every 100 ms and records each outcome.
const DATABASE_CALLER = `/* SERVICE_RESTART_IO */
const net = require('node:net'), fs = require('node:fs');
const log = process.argv[1];
function call() {
    return new Promise(resolve => {
        const url = new URL(process.env.DATABASE_URL);
        const socket = net.createConnection(Number(url.port), url.hostname);
        const settle = outcome => { clearTimeout(timer); socket.destroy(); resolve(outcome); };
        const timer = setTimeout(() => settle('timeout'), 2000);
        socket.once('error', error => settle(error.code || 'error'));
        socket.once('data', () => settle('ok'));
        socket.once('connect', () => {
            const parameters = Buffer.from('user\\0user\\0database\\0db\\0\\0');
            const startup = Buffer.alloc(8);
            startup.writeInt32BE(startup.length + parameters.length); startup.writeInt32BE(196608, 4);
            const text = Buffer.from('SELECT id FROM items\\0');
            const header = Buffer.alloc(5); header.write('Q'); header.writeInt32BE(text.length + 4, 1);
            socket.write(Buffer.concat([startup, parameters, header, text]));
        });
    });
}
(async () => { for (;;) { fs.appendFileSync(log, (await call()) + '\\n'); await new Promise(resolve => setTimeout(resolve, 100)); } })();
`;

async function freePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('No listener address');
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
}

describe('Project Service capture across a daemon restart', () => {
  it.each([
    ['capture on', true, false],
    ['capture turned off before the restart', true, true],
    ['launched without capture', false, false],
    ['unreadable Capture preference', 'unreadable', false],
  ] as const)(
    'tells the person an adopted service lost its capture listeners, and Restart clears it (%s)',
    async (_name, captureOnAtLaunch, turnedOffBeforeRestart) => {
      const directory = await mkdtemp(join(tmpdir(), 'project-service-capture-restart-'));
      const callLog = join(directory, 'calls.log');
      const database = createCaptureSqliteFixture();
      for (const migration of captureMigrations) await migration.up(database.db);
      const runtime = await createCaptureRuntime({
        database: database.db,
        normalizeStatement: createPostgresqlObservationNormalizer(),
        publish: () => {},
      });
      // A PostgreSQL stand-in: it completes every simple query, which is all the service's call needs.
      const upstream: Server = createServer((socket) => {
        let buffered = Buffer.alloc(0);
        socket.on('data', (chunk) => {
          buffered = Buffer.concat([buffered, chunk]);
          if (buffered.at(-1) === 0 && buffered.includes('SELECT id FROM '))
            socket.write(Buffer.from('430000000d53454c4543542031005a0000000549', 'hex'));
        });
      });
      upstream.listen(0, '127.0.0.1');
      await once(upstream, 'listening');
      const upstreamPort = (upstream.address() as { port: number }).port;
      const workspace = { id: 'workspace-one', serverId: 'home', machineId: 'machine-one', rootPath: directory, createdAtMs: 1 };
      const listenerPorts = new Map<string, number>();
      const leases: Awaited<ReturnType<typeof bindLocalCapture>>[] = [];
      const contribution = createLocalCaptureContribution({
        environmentNames: ['DATABASE_URL'],
        acquireLocalCapture: async (options) => {
          const lease = await bindLocalCapture({ ...options, runtime });
          leases.push(lease);
          return lease;
        },
      });
      // One launch preparation, as the Service starter does it: the real preparation and the real capture contribution.
      const prepareLaunch = async (captureOn: boolean | 'unreadable') => {
        const prepared = await prepareProjectLaunchEnvironment({
          workspace, requirements: [],
          originalEnvironment: { DATABASE_URL: `postgres://user@127.0.0.1:${upstreamPort}/db` },
          service: {
            project: { serverId: 'home', projectId: 'project' }, serviceId: 'project:web', serviceName: 'web',
            executionPlacement: { mode: 'native', machineId: workspace.machineId }, assignedPorts: {},
            async prepareServiceLaunchEnvironments(input) {
              return [{ contribution: { pluginId: 'happier.telemetry', localId: 'capture-launch' },
                result: await contribution.prepare({
                  ...input,
                  readEnvironment: () => input.readEnvironment(['DATABASE_URL']),
                  workspace, physicalRootIdentity: directory,
                  requester: { accountId: 'account-one', installationId: 'install-one' },
                  async readAccountKv() {
                    if (captureOn === 'unreadable') throw new Error('Account storage unavailable');
                    return { version: 1, value: captureOn };
                  },
                  async requestListenerPorts(keys) {
                    return { kind: 'ready', assignment: { ports: [], listenerPorts: Object.fromEntries(
                      await Promise.all(keys.map(async (key) => {
                        if (!listenerPorts.has(key)) listenerPorts.set(key, await freePort());
                        return [key, listenerPorts.get(key)!] as const;
                      }))) } };
                  },
                }) }];
            },
          },
        });
        if (prepared.kind !== 'prepared') throw new Error('Expected prepared launch environment');
        expect(prepared.launchInput.serviceDiagnostics).toEqual(captureOn === 'unreadable' ? [{
          code: 'requester_account_material_unavailable', severity: 'warning',
          message: expect.stringContaining('Capture preference could not be read'),
        }] : []);
        return prepared.launchInput;
      };
      const createOwner = () => createManagedServicesOwner({
        projectServiceStateDirectory: directory,
        processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon' }),
        dependencies() { throw new Error('Project services do not acquire plugin dependencies'); },
        resolveScope() { return null; },
      });
      const start = async (owner: ReturnType<typeof createOwner>, captureOn: boolean | 'unreadable') => {
        const launchInput = await prepareLaunch(captureOn);
        const handle = await owner.superviseProject({
          kind: 'workspace', workspace, cwd: directory, serviceId: 'project:web', specIdentity: 'reviewed-web', isCurrent: () => true,
          declaration: { workspaceRefId: workspace.id, selection: { kind: 'manifest', name: 'web' } },
          requester: { serverId: workspace.serverId, machineId: workspace.machineId, accountId: 'account-one', installationId: 'install-one' },
          processSpec: { mode: { kind: 'managedSpawn', endpointNone: true } },
          // The Service starter hands the preparation's facts to the launch; its own mapping is covered through the real starter.
          authorizeLaunch: async () => ({
            command: process.execPath, args: ['-e', DATABASE_CALLER, callLog], env: launchInput.environment, cwd: directory,
            launchEnvironmentDiagnostics: launchInput.serviceDiagnostics,
            ...(launchInput.daemonBoundEnvironment ? { daemonBoundEnvironment: true as const } : {}),
            release: async () => { await launchInput.releaseServiceEnvironment?.(); },
          }),
        });
        return { handle, launchInput };
      };
      const feed = (owner: ReturnType<typeof createOwner>) => createLocalServiceLauncherFeed({
        machineId: workspace.machineId, projectManagedServices: owner,
        inventoryRegistry: createLocalServiceInventoryRegistry(), previewRegistry: createLocalServicePreviewRegistry(),
      });
      const rowDiagnostics = async (owner: ReturnType<typeof createOwner>) => {
        const snapshot = LocalServiceLauncherSnapshotV1Schema.parse(await feed(owner).getSnapshot({
          projection: 'managed_bindings' as const, workspaceRoot: workspace.rootPath }));
        return snapshot.targets.find((target) => target.serviceState === 'running')?.diagnostics?.map((diagnostic) => diagnostic.code);
      };
      const calls = async () => (await readFile(callLog, 'utf8').catch(() => '')).split('\n').filter(Boolean);
      const settledCalls = async (count: number) => {
        const from = (await calls()).length;
        await vi.waitFor(async () => expect((await calls()).length).toBeGreaterThanOrEqual(from + count), { timeout: 10_000 });
        return new Set((await calls()).slice(from));
      };
      const before = createOwner();
      let after: ReturnType<typeof createOwner> | undefined;
      let launches: Awaited<ReturnType<typeof start>>['launchInput'][] = [];
      try {
        const first = await start(before, captureOnAtLaunch);
        launches.push(first.launchInput);
        expect(await settledCalls(3)).toEqual(new Set(['ok']));
        if (captureOnAtLaunch === 'unreadable') {
          expect(await rowDiagnostics(before)).toEqual(['requester_account_material_unavailable']);
          expect(await database.db.query('SELECT id FROM captureSummaries')).toEqual([]);
          return;
        }
        if (turnedOffBeforeRestart) {
          // Off stops recording only; the running service keeps routing through the same listener.
          await Promise.all(leases.map((lease) => lease.stopRecording()));
          expect(await settledCalls(3)).toEqual(new Set(['ok']));
        }
        // The daemon restart: the service process survives; the old daemon's listeners die with it.
        await before.dispose({ preserveProjectServices: true });
        for (const child of serviceChildren.splice(0)) { child.stdout?.destroy(); child.stderr?.destroy(); }
        await first.launchInput.releaseServiceEnvironment?.();
        after = createOwner();
        const adopted = await rowDiagnostics(after);
        if (captureOnAtLaunch) {
          // The row says what is wrong, with capture on or off, and it is true: the service's calls fail.
          expect(adopted).toEqual([LOCAL_SERVICE_LAUNCH_LISTENERS_LOST_CODE_V1]);
          expect(await settledCalls(3)).toEqual(new Set(['ECONNREFUSED']));
          // Restart: the same Stop, then a fresh launch under the new daemon.
          const adoptedHandle = after.listProjectServices()[0]!;
          expect(await adoptedHandle.stop()).toEqual({ status: 'stopped' });
          launches.push((await start(after, captureOnAtLaunch)).launchInput);
          expect(await settledCalls(3)).toEqual(new Set(['ok']));
          expect(await rowDiagnostics(after)).toBeUndefined();
        } else {
          // A service that was never captured has nothing to lose and shows no notice.
          expect(adopted).toBeUndefined();
          expect(await settledCalls(3)).toEqual(new Set(['ok']));
        }
      } finally {
        try {
          for (const handle of after?.listProjectServices() ?? []) await handle.stop();
          await after?.dispose();
          await before.dispose();
        } finally {
          for (const launchInput of launches) await launchInput.releaseServiceEnvironment?.();
          await new Promise<void>((resolve) => upstream.close(() => resolve()));
          database.close();
          await rm(directory, { recursive: true, force: true });
        }
      }
    },
  );
});
