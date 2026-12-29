import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os, { arch, tmpdir } from 'node:os';

import { resolvePersonalHomeRuntimeArtifactPaths, resolvePersonalHomeRuntimeLayout } from '@happier-dev/cli-common/firstPartyRuntime';
import type { CliUpdateFacts } from '@happier-dev/protocol/machines/cliUpdateFacts';
import { join } from 'node:path';
import { Server } from 'socket.io';
import { io } from 'socket.io-client';
import { describe, expect, it, vi } from 'vitest';

import { ApiMachineClient } from '@/api/apiMachine';
import { createMachineContentCodec } from '@/api/machine/machineStoredContent';
import type { Machine } from '@/api/types';
import { MachineUpdateStateRequestSchema, MachineUpdateMetadataRequestSchema } from '@happier-dev/protocol/machines/metadataUpdate';
import { MachinePublishedDaemonStateV1Schema, MachinePublishedMetadataV1Schema, StoredMachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { resolveAcpPlatformFitV1 } from '@happier-dev/protocol/acp/catalog/registry/acpPlatformFitV1';
import { AcpBackendLaunchV1Schema } from '@happier-dev/protocol/acp/catalog/settingsV1';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createCliRegistryHostV1 } from '@/registries/createCliRegistryHost';
import { createDeferred } from '@/testkit/async/deferred';
import { writeStartupReceiptFromEnvironment } from '../../../server/sources/app/runtime/startupReceipt';
import { createDaemonServerWorkBudget, createDaemonServerWorkScheduler } from './serverWork';
import { bootstrapMachineSyncRuntime, retireMachineSyncRuntimeAttempt } from './machine/bootstrapMachineSyncRuntime';
import type { BootstrapMachineSyncRuntimeResult } from './machine/bootstrapMachineSyncRuntime';
import {
  isMachineDaemonFiniteTransferApplicationSupported,
  isMachineDaemonIrohTransferApplicationSupported,
} from '../../../ui/sources/sync/domains/transfers/runtime/transferRuntime/availability/machineDaemonTransferState';
import { createDaemonTransferRuntimeState, createDaemonTransferRuntimeStatePublisher } from './transferRuntimeState';
import { buildMachineDisplayMetadata } from '../../../ui/sources/sync/domains/machines/machineDisplayRenderable';

describe('lazy transfer declaration through Machine publication', () => {
  it.each([
    { mode: 'plain', refuses: false },
    { mode: 'plain', refuses: true },
    { mode: 'e2ee', refuses: false },
    { mode: 'e2ee', refuses: true },
  ] as const)('publishes the initial declaration and isolates Home placement in $mode mode (refusal: $refuses)', async ({ mode, refuses }) => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-transfer-bootstrap-'));
    const localHome = vi.spyOn(os, 'homedir').mockReturnValue(homeDir);
    const installHome = async (channel: 'stable' | 'alpha', homeServerIdentityId: string) => {
      const env = channel === 'stable' ? { HAPPIER_SERVER_LIGHT_DATA_DIR: join(homeDir, 'configured-home-data') } : {};
      const layout = resolvePersonalHomeRuntimeLayout({ channel, homeDir, env });
      await mkdir(layout.dataDir, { recursive: true });
      await mkdir(layout.configDir, { recursive: true });
      await writeFile(join(layout.configDir, 'server.env'), Object.entries(env).map(([key, value]) => `${key}=${value}`).join('\n'));
      const { startupReceiptPath } = resolvePersonalHomeRuntimeArtifactPaths(layout);
      if (channel === 'stable') {
        await writeStartupReceiptFromEnvironment({
          HAPPIER_SERVER_STARTUP_RECEIPT_PATH: startupReceiptPath,
          HAPPIER_SERVER_STARTUP_RECEIPT_NONCE: 'startup-test',
        }, { server: { address: () => ({ address: '127.0.0.1', port: 4321, family: 'IPv4' }) } }, null, homeServerIdentityId);
      } else {
        await writeFile(startupReceiptPath, JSON.stringify({
          nonce: 'startup-test', pid: process.pid, host: '127.0.0.1', port: 4321,
          personalHomeReadiness: { authenticated: true, homeServerIdentityId, accountCount: 1, sessionCount: 0 },
        }));
      }
      return startupReceiptPath;
    };
    const matchingReceipt = await installHome('stable', 'srv_transfer_test_home');
    await installHome('alpha', 'srv_another_home');
    const features = FeaturesResponseSchema.parse({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_transfer_test_home' } } });
    const http = createServer((_request, response) => {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(features));
    });
    const sockets = new Server(http, { path: '/v1/updates/' });
    const machine: Machine = {
      id: 'bootstrap-transfer-machine', metadata: null, metadataVersion: 0,
      daemonState: { status: 'running' }, daemonStateVersion: 0,
      ...(mode === 'plain' ? { encryptionMode: 'plain' as const }
        : { encryptionKey: new Uint8Array(32).fill(7), encryptionVariant: 'legacy' as const }),
    };
    const codec = createMachineContentCodec(machine);
    let connected = false;
    let observed: unknown;
    const metadataPublished = createDeferred<ReturnType<typeof StoredMachinePublishedMetadataV1Schema.parse>>();
    const metadataRequests: object[] = [];
    let metadataVersion = 0;
    let metadata: object = {};
    let changed: (() => void) | undefined;
    let latestVersion: string | null = null;
    const readCliUpdateFacts = (): CliUpdateFacts => ({
      currentVersion: '0.3.0', latestVersion, channel: 'stable', installSource: 'other',
      updateCommand: null, canUpdateRemotely: false, lastUpdate: null,
    });
    let version = 0;
    sockets.on('connection', socket => {
      connected = true;
      socket.on(SOCKET_RPC_EVENTS.REGISTER, (request: { method: string }) => socket.emit(SOCKET_RPC_EVENTS.REGISTERED, { method: request.method }));
      socket.on('machine-update-operation-protocol-capabilities', (_raw, acknowledge) => acknowledge({ v: 1, result: 'success', revision: 1 }));
      socket.on('machine-update-metadata', (raw: unknown, acknowledge: (answer: unknown) => void) => {
        const request = MachineUpdateMetadataRequestSchema.parse(raw);
        const opened = codec.decodeStored(request.metadata) as object;
        metadataRequests.push(opened);
        if (refuses && Reflect.get(opened, 'hostsHome') === true) {
          acknowledge({ result: 'error', message: 'Invalid parameters' });
          return;
        }
        metadata = opened;
        metadataVersion += 1;
        acknowledge({ result: 'success', version: metadataVersion, metadata: request.metadata });
        metadataPublished.resolve(StoredMachinePublishedMetadataV1Schema.parse(opened));
      });
      socket.on('machine-update-state', (raw: unknown, acknowledge: (answer: unknown) => void) => {
        const request = MachineUpdateStateRequestSchema.parse(raw);
        observed = MachinePublishedDaemonStateV1Schema.parse(codec.decodeStored(request.daemonState));
        version += 1;
        acknowledge({ result: 'success', version, daemonState: request.daemonState });
      });
    });
    await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
    const address = http.address();
    if (!address || typeof address === 'string') throw new Error('Missing loopback socket endpoint');
    // The client keeps the Home address it was created with.
    const client = runWithServerHttpBaseUrl(`http://127.0.0.1:${address.port}`, () => new ApiMachineClient('test-token', machine, undefined, {
      resolveServerFeaturesSnapshot: async () => ({ status: 'ready', features }),
    }));
    const initialTransferState = createDaemonTransferRuntimeState({ directPeer: {
      featureEnabled: false, serverEnabled: false,
    } });
    const publisher = createDaemonTransferRuntimeStatePublisher({ initialTransferState });
    let runtime: BootstrapMachineSyncRuntimeResult | undefined;
    try {
      expect(connected).toBe(false);
      runtime = await runWithServerHttpBaseUrl(`http://127.0.0.1:${address.port}`, () => bootstrapMachineSyncRuntime({
        cliVersion: 'test', machineId: machine.id, machine,
        happyHomeDir: homeDir, happyLibDir: homeDir, preferredHost: '127.0.0.1', filesystemAccessPolicy: { kind: 'osUser' },
        takeoverRequested: false, isShuttingDown: () => false,
        createConnectedApiMachine: () => client,
        attachTransferRuntimeStatePublisher: target => publisher.attachApiMachine(target),
        startAutomationWorkerForMachine: () => null,
        startMemoryWorkerForMachine: async () => null,
        startVoiceInferenceWorkerForMachine: async () => null,
        spawnSessionForInternalResume: async () => ({ type: 'success', sessionId: 'unused' }),
        spawnSession: async () => ({ type: 'success', sessionId: 'unused' }),
        stopSession: async () => ({ status: 'stopped' }), isSessionAlreadyRunning: async () => false,
        loadLocalSessionMetadataForHandoff: async () => null,
        beforeShutdown: async () => {}, requestShutdown: () => {}, directPeerServerLifecycle: null,
        directTransferRegistryHost: createCliRegistryHostV1(), connectedServiceRefreshLoopHandle: null,
        connectedServiceQuotasLoopHandle: null,
        daemonServerWorkScheduler: createDaemonServerWorkScheduler({ budget: createDaemonServerWorkBudget({ maxConcurrentWrites: 1 }) }),
        getServerFeaturesSnapshot: () => ({ status: 'ready', features }),
        resolveCurrentServerIdentityId: () => 'srv_transfer_test_home',
        readCliUpdateFacts,
        watchCliUpdateRecord: (listener) => { changed = listener; return () => { changed = undefined; }; },
      }));
      await expect.poll(() => isMachineDaemonFiniteTransferApplicationSupported(observed), { timeout: 15_000 }).toBe(true);
      expect(connected).toBe(true);
      expect(observed).toMatchObject({ transfer: initialTransferState });
      expect(isMachineDaemonIrohTransferApplicationSupported(observed)).toBe(false);
      // Exercise the actual reconnect publication, strict wire/storage readers and
      // UI projection; a metadata helper alone cannot detect a missing bootstrap binding.
      const observedMetadata = await metadataPublished.promise;
      const display = buildMachineDisplayMetadata(MachinePublishedMetadataV1Schema.parse(observedMetadata))!;
      expect(display.arch).toBe(arch());
      expect(display.platform).toBe(process.platform);
      const launch = AcpBackendLaunchV1Schema.parse({ kind: 'npm', package: '@fixture/agent', version: '1.0.0', args: [] });
      expect(resolveAcpPlatformFitV1(launch, {
        platform: display.platform ?? null, arch: display.arch ?? null,
      })).toMatchObject({ kind: 'can_run', via: 'npm' });
      await expect.poll(() => metadataRequests.length).toBe(2);
      expect(metadataRequests[0]).not.toHaveProperty('hostsHome');
      expect(metadataRequests[1]).toEqual({ ...metadataRequests[0], hostsHome: true });
      expect(metadata).toEqual(metadataRequests[refuses ? 0 : 1]);

      // A receipt for another live Home cannot keep this Home's positive fact alive.
      await rm(matchingReceipt);
      latestVersion = '0.3.1';
      changed?.();
      await expect.poll(() => metadata, { timeout: 15_000 }).toMatchObject({ cliUpdate: { latestVersion } });
      await expect.poll(() => metadata).not.toHaveProperty('hostsHome');
      expect(metadataRequests).toHaveLength(refuses ? 3 : 4);
      expect(metadataRequests[2]).toMatchObject({ host: '127.0.0.1', cliUpdate: { latestVersion } });
      if (refuses) expect(metadataRequests[2]).not.toHaveProperty('hostsHome');
    } finally {
      localHome.mockRestore();
      if (runtime) await retireMachineSyncRuntimeAttempt(runtime);
      else await client.shutdown();
      await new Promise<void>(resolve => sockets.close(() => resolve()));
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it.each(['plain', 'e2ee'] as const)('publishes and refreshes the current Home application through real %s socket/codec wiring', async mode => {
    const initialTransferState = createDaemonTransferRuntimeState({ directPeer: {
      featureEnabled: false, serverEnabled: false,
    } });
    const machine: Machine = {
      id: 'lazy-transfer-machine', metadata: null, metadataVersion: 0, daemonStateVersion: 0,
      daemonState: { status: 'running', pid: 123 },
      ...(mode === 'plain' ? { encryptionMode: 'plain' as const }
        : { encryptionKey: new Uint8Array(32).fill(7), encryptionVariant: 'legacy' as const }),
    };
    const codec = createMachineContentCodec(machine);
    const client = new ApiMachineClient('test-token', machine);
    const http = createServer();
    const sockets = new Server(http);
    let version = 0;
    let published: unknown;
    // Home is the external transport boundary. Validate its real strict request
    // and stored-content consumers; production publication and crypto stay real.
    sockets.on('connection', socket => socket.on('machine-update-state', (raw: unknown, acknowledge: (answer: unknown) => void) => {
      const request = MachineUpdateStateRequestSchema.parse(raw);
      published = MachinePublishedDaemonStateV1Schema.parse(codec.decodeStored(request.daemonState));
      expect(request.expectedVersion).toBe(version);
      version += 1;
      acknowledge({ result: 'success', version, daemonState: request.daemonState });
    }));
    await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
    const address = http.address();
    if (!address || typeof address === 'string') throw new Error('Missing loopback socket endpoint');
    const socket = io(`http://127.0.0.1:${address.port}`, { autoConnect: false, reconnection: false });
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve); socket.once('connect_error', reject); socket.connect();
      });
      // The already admitted transport is the private boundary exercised by
      // ApiMachineClient.updateDaemonState, without starting unrelated workers.
      Reflect.set(client, 'socket', socket);
      const publisher = createDaemonTransferRuntimeStatePublisher({ initialTransferState });
      await publisher.attachApiMachine(client);
      expect(isMachineDaemonFiniteTransferApplicationSupported(published)).toBe(true);
      expect(isMachineDaemonIrohTransferApplicationSupported(published)).toBe(false);
      expect(machine.daemonState?.transfer).toEqual(initialTransferState);
      expect(machine.daemonState?.pid).toBe(123);
      // A reconnect with a retained predecessor projection must use this live
      // bootstrap, even without a direct-listener lifecycle event.
      machine.daemonState = { status: 'running', pid: 456, transfer: {
        ...initialTransferState, supported: { import: false, export: false },
      } };
      await publisher.attachApiMachine(client);
      expect(isMachineDaemonFiniteTransferApplicationSupported(published)).toBe(true);
      expect(machine.daemonState?.transfer).toEqual(initialTransferState);
      expect(machine.daemonState?.pid).toBe(456);
    } finally {
      socket.disconnect();
      await new Promise<void>(resolve => sockets.close(() => resolve()));
    }
  });
});
