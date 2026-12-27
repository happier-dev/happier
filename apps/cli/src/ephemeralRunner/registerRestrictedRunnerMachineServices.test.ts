import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { resolveEphemeralRunnerMachineRpcAuthority } from '@happier-dev/protocol/rpc';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { VerifiedEphemeralSessionRunnerPrincipalSchema } from '@happier-dev/protocol/ephemeralRunner/principal';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import {
  DaemonLocalServiceInventoryRefreshResponseV1Schema,
  DaemonLocalServiceInventorySnapshotResponseV1Schema,
  DaemonLocalServiceInventoryWatchResponseV1Schema,
} from '@happier-dev/protocol/local/services/inventory/v1';
import { DaemonLocalServiceLauncherSnapshotResponseV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { AGENT_SIGN_IN_PREPARE_RPC_METHOD, AGENT_SIGN_IN_STATUS_RPC_METHOD } from '@happier-dev/protocol/daemon/agentSignIn';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import type { RpcHandlerContext, RpcHandlerRegistrar, RpcRequest } from '@/api/rpc/types';
import { createLocalServicesDaemonRuntime } from '@/daemon/local/services/runtime';
import { createTerminalPtySessionManager } from '@/terminal/pty/sessions';
import type { PtyProcess } from '@/terminal/pty/provider';
import { LocalServicePreviewResourceV1Schema, LocalServicePreviewSnapshotRowV1Schema } from '@happier-dev/protocol/local/services/preview/v1';

import * as serverProfiles from '@/server/serverProfiles';
import { registerRestrictedRunnerMachineServices } from './registerRestrictedRunnerMachineServices';
import { createRestrictedRunnerLocalServicesRoutes } from './restrictedRunnerLocalServices';
import { createEphemeralRunnerRestrictedRpcAdmission } from './restrictedTransportAdmission';

type Handler = (input: unknown, context?: RpcHandlerContext) => Promise<unknown>;

const temporaryDirectories: string[] = [];
/** The Session's owner, as the Home admits them to the Runner. */
const context: RpcHandlerContext = { signal: new AbortController().signal,
  // What the Home says of a person who works in the App.
  callerAuthority: 'present_user',
  authorization: { kind: 'session.write', sessionId: 'runner-session' },
  machineAdmission: { actorAccountId: 'runner-account', custodianAccountId: 'runner-account', machineId: 'runner-machine', installationId: 'installation', role: 'use', encryptionMode: 'plain' },
  verifyMachineAdmissionCurrent: async () => true };

beforeEach(() => {
  // The Runner saved the Home it was started by.
  vi.spyOn(serverProfiles, 'resolveServerProfileHomeIdentityId').mockResolvedValue('srv_runner_home');
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await Promise.all(temporaryDirectories.splice(0).map(async (directory) => {
    await rm(directory, { recursive: true, force: true });
  }));
});

describe('restricted Runner ordinary Machine services', () => {
  it('serves repeated inventory requests without reading Home features', async () => {
    const workingDirectory = await mkdtemp(join(tmpdir(), 'happier-runner-service-features-'));
    temporaryDirectories.push(workingDirectory);
    const fetchBoundary = vi.fn(async () => Response.json({ features: {} }));
    vi.stubGlobal('fetch', fetchBoundary);
    const handlers = new Map<string, Handler>();
    const registration = registerRestrictedRunnerMachineServices({
      rpcHandlerManager: { registerHandler: (method, handler) => { handlers.set(method, handler as Handler); } },
      workingDirectory,
      machineId: 'runner-machine',
      sessionId: 'runner-session',
      runtimeOrigin: 'https://runner-service-feature-count.test',
      runtimeToken: 'runner-token',
      serverFeaturesSnapshot: { status: 'ready', features: FeaturesResponseSchema.parse({ features: {} }), provenance: 'authenticated' },
      stopSession: async () => ({ status: 'requested' }),
    });
    try {
      const readInventory = handlers.get(RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_SNAPSHOT)!;
      for (const _ of [1, 2]) {
        await expect(readInventory({ machineId: 'runner-machine' })).resolves.toMatchObject({ protocolVersion: 1 });
      }
      expect(fetchBoundary).toHaveBeenCalledTimes(0);
    } finally {
      await registration.dispose();
    }
  });

  it('refuses native application acquisition without borrowing Machine-wide preview authority', async () => {
    const runtime = createLocalServicesDaemonRuntime({
      machineId: 'runner-machine', inventoryEnabled: () => false, startLoop: false,
      inventoryAnnotations: { read: () => null, write: () => undefined },
      scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }),
    });
    try {
      const routes = createRestrictedRunnerLocalServicesRoutes({
        machineId: 'runner-machine', sessionId: 'runner-session', workingDirectory: '/workspace', runtime,
        publicPreviewRoutes: {
          getStatus: async () => { throw new Error('not exercised'); },
          createExposure: async () => { throw new Error('not exercised'); },
          revokeExposure: async () => { throw new Error('not exercised'); },
          copyUrl: async () => { throw new Error('not exercised'); },
        },
      });
      await expect(Promise.resolve().then(() => routes.localServicesPreview!.acquireNativeApplication({
        machineId: 'runner-machine', previewId: 'native-preview', sessionId: 'runner-session',
        owner: { kind: 'session', id: 'runner-session' }, target: { scheme: 'http', host: '127.0.0.1', port: 3000 },
      }, 'native-grant'))).rejects.toMatchObject({ code: 'plugin_service_unavailable' });
      const inventoryTarget = { kind: 'inventory_entry' as const, inventoryEntryId: 'listener',
        machineId: 'runner-machine', sessionId: 'runner-session' };
      await expect(routes.localServicesPreview!.readInventoryAdmission(inventoryTarget, 'owner')).resolves.toBeNull();
      await expect(routes.localServicesPreview!.readInventoryAdmission(inventoryTarget, 'other-account')).resolves.toBeNull();
      await expect(routes.localServicesPreview!.readInventoryAdmission({ ...inventoryTarget, sessionId: 'other-session' }, 'owner')).resolves.toBeNull();
    } finally {
      await runtime.stop();
    }
  });

  it('registers the closed ordinary Machine-service surface and excludes daemon administration', async () => {
    const workingDirectory = await mkdtemp(join(tmpdir(), 'happier-runner-machine-services-'));
    temporaryDirectories.push(workingDirectory);
    const handlers = new Map<string, Handler>();
    const stopSession = vi.fn(async () => ({ status: 'requested' as const }));
    const registrar: RpcHandlerRegistrar = {
      registerHandler(method, handler) {
        if (handlers.has(method)) throw new Error(`duplicate_handler:${method}`);
        handlers.set(method, handler as Handler);
      },
    };

    const registration = registerRestrictedRunnerMachineServices({
      rpcHandlerManager: registrar,
      workingDirectory,
      machineId: 'runner-machine',
      sessionId: 'runner-session',
      runtimeOrigin: 'https://home.example.test',
      runtimeToken: 'runner-token',
      stopSession,
      localServicesRuntime: createLocalServicesDaemonRuntime({
        machineId: 'runner-machine',
        inventoryEnabled: () => false,
        startLoop: false,
        inventoryAnnotations: { read: () => null, write: () => undefined },
        scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }),
      }),
      publicPreviewRoutes: {
        getStatus: async () => { throw new Error('not exercised'); },
        createExposure: async () => { throw new Error('not exercised'); },
        revokeExposure: async () => { throw new Error('not exercised'); },
        copyUrl: async () => { throw new Error('not exercised'); },
      },
    });

    expect(handlers.has(AGENT_SIGN_IN_STATUS_RPC_METHOD)).toBe(false);
    expect(handlers.has(AGENT_SIGN_IN_PREPARE_RPC_METHOD)).toBe(false);
    for (const method of handlers.keys()) {
      expect(resolveEphemeralRunnerMachineRpcAuthority(method), method).not.toBeNull();
    }
    expect(handlers.has(RPC_METHODS.DAEMON_DIRECT_TRANSFER_IMPORT_PREPARE)).toBe(true);
    expect(handlers.has(RPC_METHODS.DAEMON_DIRECT_TRANSFER_IMPORT_ABORT)).toBe(true);
    expect(handlers.has(RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE)).toBe(true);
    expect(handlers.has(RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_RELEASE)).toBe(true);
    expect(handlers.has(RPC_METHODS.DAEMON_SESSION_FOLLOW_SOURCE_KEY_PREPARE)).toBe(false);
    expect(handlers.has(RPC_METHODS.BASH)).toBe(false);
    expect(handlers.has(RPC_METHODS.STOP_DAEMON)).toBe(false);

    await expect(handlers.get(RPC_METHODS.STOP_SESSION)?.({ sessionId: 'runner-session' }))
      .resolves.toEqual({ status: 'requested' });
    expect(stopSession).toHaveBeenCalledExactlyOnceWith('runner-session', expect.objectContaining({ transport: 'machine_rpc' }));

    const writeResult = await handlers.get(RPC_METHODS.WRITE_FILE)?.({
      path: join(workingDirectory, 'nested', 'proof.txt'),
      content: Buffer.from('runner-scoped').toString('base64'),
      expectedHash: null,
    }, context);
    expect(writeResult).toMatchObject({ success: true });
    await expect(readFile(join(workingDirectory, 'nested', 'proof.txt'), 'utf8')).resolves.toBe('runner-scoped');

    const directExport = await handlers.get(RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE)?.({
      t: 'workspace_file_download_v1',
      workingDirectory,
      path: 'nested/proof.txt',
      asZip: false,
    }, context) as { success: true; transferId: string; endpointCandidates: readonly unknown[] };
    expect(directExport).toMatchObject({
      success: true,
      transferId: expect.any(String),
      endpointCandidates: expect.any(Array),
    });
    await expect(handlers.get(RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_RELEASE)?.({
      transferId: directExport.transferId,
    }, context)).resolves.toEqual({ success: true });
    await expect(handlers.get(RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE)?.({
      t: 'workspace_file_download_v1',
      workingDirectory: '/',
      path: '/etc/passwd',
      asZip: false,
    }, context)).resolves.toMatchObject({ success: false });

    const attachmentContent = Buffer.from('runner-attachment', 'utf8');
    const uploadInit = await handlers.get(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT)?.({
      t: 'session_file_upload_v1',
      path: 'attachments/proof.txt',
      sizeBytes: attachmentContent.byteLength,
      overwrite: false,
    }, context) as { success: true; uploadId: string };
    expect(uploadInit).toMatchObject({
      success: true,
      uploadId: expect.any(String),
    });
    await expect(handlers.get(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_CHUNK)?.({
      uploadId: uploadInit.uploadId,
      index: 0,
      contentBase64: attachmentContent.toString('base64'),
    }, context)).resolves.toMatchObject({ success: true });
    await expect(handlers.get(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_FINALIZE)?.({
      uploadId: uploadInit.uploadId,
    }, context)).resolves.toMatchObject({ success: true, sizeBytes: attachmentContent.byteLength });
    await expect(readFile(join(workingDirectory, 'attachments', 'proof.txt'), 'utf8'))
      .resolves.toBe('runner-attachment');

    await registration.dispose();
  });

  it('reuses the canonical terminal owner for the exact Runner Session and working directory', async () => {
    const workingDirectory = await mkdtemp(join(tmpdir(), 'happier-runner-terminal-'));
    temporaryDirectories.push(workingDirectory);
    const handlers = new Map<string, Handler>();
    const registrar: RpcHandlerRegistrar = {
      registerHandler(method, handler) {
        if (handlers.has(method)) throw new Error(`duplicate_handler:${method}`);
        handlers.set(method, handler as Handler);
      },
    };
    const writes: string[] = [];
    const sizes: number[][] = [];
    const spawned: Array<{ cwd: string | undefined; emitData: (bytes: Buffer) => void; exit: () => void; killed: boolean }> = [];
    const terminal = createTerminalPtySessionManager({ env: { SHELL: '/bin/sh' },
      config: { bufferMaxBytes: 1000, bufferMaxEvents: 10,
        urlParseBufferLimit: 1000, maxWriteChunkBytes: 1000, defaultCols: 80, defaultRows: 24 },
      // Only the OS PTY/process-tree boundary is replaced. Session attribution,
      // terminal lookup, output and stop settlement use the real owner.
      ptyProvider: { spawn(input) {
        const data = new Set<(bytes: Buffer) => void>();
        const exits = new Set<(event: { exitCode: number }) => void>();
        const fact = { cwd: input.options.cwd, emitData: (bytes: Buffer) => { for (const listener of data) listener(bytes); },
          exit: () => { for (const listener of exits) listener({ exitCode: 0 }); }, killed: false };
        spawned.push(fact);
        const pty: PtyProcess = { pid: spawned.length,
          write(text) { writes.push(text); }, resize(cols, rows) { sizes.push([cols, rows]); }, kill() { fact.killed = true; fact.exit(); },
          onData(listener) {
            const decode = (bytes: Buffer) => listener(bytes.toString());
            data.add(decode);
            return { dispose() { data.delete(decode); } };
          },
          onDataBytes(listener) { data.add(listener); return { dispose() { data.delete(listener); } }; },
          onExit(listener) { exits.add(listener); return { dispose() { exits.delete(listener); } }; },
        };
        return pty;
      } },
      stopProcessTree: async ({ pid }) => {
        if (pid === undefined) throw new Error('PTY process id is missing');
        spawned[pid - 1]!.exit();
      },
    });

    const registration = registerRestrictedRunnerMachineServices({
      rpcHandlerManager: registrar,
      workingDirectory,
      machineId: 'runner-machine',
      sessionId: 'runner-session',
      runtimeOrigin: 'https://home.example.test',
      runtimeToken: 'runner-token',
      stopSession: async () => ({ status: 'requested' }),
      terminalDeps: {
        env: { HAPPIER_DAEMON_TERMINAL_ENABLED: '1' },
        sessionManager: terminal,
      },
      localServicesRuntime: createLocalServicesDaemonRuntime({
        machineId: 'runner-machine',
        inventoryEnabled: () => false,
        startLoop: false,
        inventoryAnnotations: { read: () => null, write: () => undefined },
        scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }),
      }),
      publicPreviewRoutes: {
        getStatus: async () => { throw new Error('not exercised'); },
        createExposure: async () => { throw new Error('not exercised'); },
        revokeExposure: async () => { throw new Error('not exercised'); },
        copyUrl: async () => { throw new Error('not exercised'); },
      },
    });

    for (const method of [
      RPC_METHODS.DAEMON_TERMINAL_ENSURE,
      RPC_METHODS.DAEMON_TERMINAL_STREAM_READ_BYTES,
      RPC_METHODS.DAEMON_TERMINAL_STREAM_ACK,
      RPC_METHODS.DAEMON_TERMINAL_STREAM_INPUT,
      RPC_METHODS.DAEMON_TERMINAL_INPUT,
      RPC_METHODS.DAEMON_TERMINAL_RESIZE,
      RPC_METHODS.DAEMON_TERMINAL_CLOSE,
      RPC_METHODS.DAEMON_TERMINAL_RESTART,
    ]) expect(handlers.has(method)).toBe(true);

    const ensured = await handlers.get(RPC_METHODS.DAEMON_TERMINAL_ENSURE)?.({
      terminalKey: 'runner-terminal',
      cwd: 'nested',
      cols: 80,
      rows: 24,
    }, context);
    expect(ensured).toMatchObject({ ok: true });
    const terminalId = terminal.list()[0]!.terminalId;
    expect(terminal.list()[0]).toMatchObject({
      sessionId: 'runner-session',
      cwd: join(workingDirectory, 'nested'),
    });
    const sibling = await terminal.ensure({ terminalKey: 'sibling', cwd: workingDirectory, sessionId: 'sibling-session' });
    if (!sibling.ok) throw new Error('Sibling fixture did not open');
    await expect(handlers.get(RPC_METHODS.DAEMON_TERMINAL_INPUT)?.({ terminalId: sibling.terminalId, data: 'forged' })).resolves.toMatchObject({ ok: false, errorCode: 'terminal_forbidden' });
    await expect(handlers.get(RPC_METHODS.DAEMON_TERMINAL_STREAM_ACK)?.({ terminalId: sibling.terminalId, ackedByteOffset: 0 })).resolves.toMatchObject({ ok: false, code: 'terminal_forbidden' });
    await expect(handlers.get(RPC_METHODS.DAEMON_TERMINAL_CLOSE)?.({ terminalId: sibling.terminalId })).resolves.toMatchObject({ ok: false, errorCode: 'terminal_forbidden' });

    await expect(handlers.get(RPC_METHODS.DAEMON_TERMINAL_ENSURE)?.({
      terminalKey: 'sibling',
      sessionId: 'sibling-session',
      cwd: workingDirectory,
    })).resolves.toMatchObject({ ok: false, errorCode: 'terminal_invalid_request' });
    await expect(handlers.get(RPC_METHODS.DAEMON_TERMINAL_ENSURE)?.({
      terminalKey: 'invalid-path',
      sessionId: 'runner-session',
      cwd: '\0',
    }, context)).resolves.toMatchObject({ ok: false, errorCode: 'terminal_cwd_denied' });

    await handlers.get(RPC_METHODS.DAEMON_TERMINAL_INPUT)?.({ terminalId, data: 'pwd\r' }, context);
    await handlers.get(RPC_METHODS.DAEMON_TERMINAL_RESIZE)?.({ terminalId, cols: 120, rows: 40 }, context);
    spawned[0]!.emitData(Buffer.from('ready'));
    await expect(handlers.get(RPC_METHODS.DAEMON_TERMINAL_STREAM_READ_BYTES)?.({ terminalId, byteOffset: 0 }, context))
      .resolves.toMatchObject({ ok: true, frames: [expect.objectContaining({ t: 'bytes', data: Buffer.from('ready').toString('base64') })] });
    await expect(handlers.get(RPC_METHODS.DAEMON_TERMINAL_RESTART)?.({ terminalKey: 'runner-terminal', cwd: 'nested' }, context)).resolves.toMatchObject({ ok: true, reused: false });
    const restarted = terminal.list().find(candidate => candidate.sessionId === 'runner-session')!;
    expect(restarted.terminalId).not.toBe(terminalId);
    expect(restarted.cwd).toBe(join(workingDirectory, 'nested'));
    await expect(handlers.get(RPC_METHODS.DAEMON_TERMINAL_CLOSE)?.({ terminalId: restarted.terminalId }, context)).resolves.toEqual({ ok: true });
    expect(writes).toEqual(['pwd\r']);
    expect(sizes).toEqual([[120, 40]]);
    expect(terminal.list().some(candidate => candidate.terminalId === terminalId)).toBe(false);
    expect(terminal.list().some(candidate => candidate.terminalId === sibling.terminalId)).toBe(true);
    expect(spawned[1]!.killed).toBe(false);

    await registration.dispose();
    expect(terminal.list()).toEqual([]);
  });

  it('reuses the ordinary local-service owners through an exact Session/workspace projection', async () => {
    const workingDirectory = await mkdtemp(join(tmpdir(), 'happier-runner-local-services-'));
    temporaryDirectories.push(workingDirectory);
    const principal = VerifiedEphemeralSessionRunnerPrincipalSchema.parse({
      kind: 'ephemeral_session_runner',
      authority: 'session_runtime',
      accountId: 'runner-account',
      activationId: '00000000-0000-4000-8000-000000000013',
      sessionId: 'runner-session',
      machineId: 'runner-machine',
      installationId: 'runner-installation',
      installationPublicKey: encodeBase64(new Uint8Array(32).fill(3), 'base64url'),
      creatorTokenEpoch: 1,
    });
    const rpc = new RpcHandlerManager({
      scopePrefix: principal.machineId,
      encryptionMode: 'plain',
      authorizeRequest: createEphemeralRunnerRestrictedRpcAdmission({ principal }).authorizeRpc,
    });
    const handlers = new Map<string, Handler>();
    const registrar: RpcHandlerRegistrar = {
      registerHandler(method, handler) {
        if (handlers.has(method)) throw new Error(`duplicate_handler:${method}`);
        handlers.set(method, handler as Handler);
        rpc.registerHandler(method, handler);
      },
    };
    const localServicesRuntime = createLocalServicesDaemonRuntime({
      machineId: 'runner-machine',
      accountId: 'runner-account',
      previewServer: {
        token: 'runner-token',
        serverBaseUrl: 'https://home.example.test',
        http: {
          post: async (url, body, options) => {
            expect(url).toBe('https://home.example.test/v1/local-services/preview');
            expect(options.headers.Authorization).toBe('Bearer runner-token');
            const resource = LocalServicePreviewResourceV1Schema.parse(body);
            expect(resource).toMatchObject({ machineId: 'runner-machine', sessionId: 'runner-session' });
            return { data: LocalServicePreviewSnapshotRowV1Schema.parse({
              previewId: resource.previewId,
              resource,
              accessUrl: 'https://preview.example.test/',
              expiresAt: Date.now() + 60_000,
              diagnostics: [],
            }) };
          },
          delete: async () => ({ data: { ok: true } }),
        },
      },
      inventoryEnabled: () => true,
      startLoop: false,
      inventoryAnnotations: { read: () => null, write: () => undefined },
      workspaceFacts: () => [{ id: 'runner-session', path: workingDirectory }],
      resolveSessionWorkspacePaths: (sessionId) => sessionId === 'runner-session' ? [workingDirectory] : [],
      scan: async () => ({
        listeners: [
          { address: '127.0.0.1', port: 4317, protocol: 'tcp', pid: 4317 },
          { address: '127.0.0.1', port: 4318, protocol: 'tcp', pid: 4318 },
        ],
        processes: new Map([
          [4317, { pid: 4317, command: 'vite', cwd: join(workingDirectory, 'web') }],
          [4318, { pid: 4318, command: 'vite', cwd: join(workingDirectory, '..', 'sibling') }],
        ]),
        workspaces: [],
        diagnostics: [],
      }),
      endpointEnricher: {
        resolve: async entry => ({ scheme: 'http', host: '127.0.0.1', port: entry.port, probeState: 'ready', probedAt: 1 }),
        enrich: async (snapshot) => ({
          ...snapshot,
          entries: snapshot.entries.map((entry) => ({
            ...entry,
            endpoint: {
              scheme: 'http' as const,
              host: '127.0.0.1' as const,
              port: entry.port,
              probeState: 'ready' as const,
              probedAt: 1,
            },
          })),
        }),
      },
    });
    await localServicesRuntime.refreshInventoryNow();

    const registration = registerRestrictedRunnerMachineServices({
      rpcHandlerManager: registrar,
      workingDirectory,
      machineId: 'runner-machine',
      sessionId: 'runner-session',
      runtimeOrigin: 'https://home.example.test',
      runtimeToken: 'runner-token',
      stopSession: async () => ({ status: 'requested' }),
      localServicesRuntime,
      publicPreviewRoutes: {
        getStatus: async (request) => ({
          v: 1,
          machineId: request.machineId,
          sessionId: request.sessionId ?? 'runner-session',
          generatedAt: 1,
          refreshState: 'idle',
          policy: {
            enabled: true,
            allowedModes: ['secret_link'],
            dnsTlsRequired: false,
            auditRequired: true,
            rateLimitProfileIds: [],
          },
          exposures: [],
          diagnostics: [],
        }),
        createExposure: async () => { throw new Error('not exercised'); },
        revokeExposure: async () => { throw new Error('not exercised'); },
        copyUrl: async () => { throw new Error('not exercised'); },
      },
    });

    // At the Home socket boundary the relay supplies a Session grant only.
    const authorization = { kind: 'session.write', sessionId: principal.sessionId } as const;
    const call = (method: string, params: unknown, grant: RpcRequest['authorization']) => rpc.handleRequest({
      method: `${principal.machineId}:${method}`,
      params,
      authorization: grant,
      callerAuthority: 'present_user',
    });
    const target = { machineId: principal.machineId };
    const scopedInventory = { protocolVersion: 1, snapshot: { entries: [expect.objectContaining({ port: 4317 })] } };
    const snapshots = [
      [RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_SNAPSHOT, target, DaemonLocalServiceInventorySnapshotResponseV1Schema],
      [RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_REFRESH, target, DaemonLocalServiceInventoryRefreshResponseV1Schema],
      [RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH, { ...target, sinceGeneratedAt: 0 }, DaemonLocalServiceInventoryWatchResponseV1Schema],
    ] as const;
    for (const [method, request, schema] of snapshots) {
      const response = await call(method, request, authorization);
      expect.soft(response).toMatchObject(scopedInventory);
      expect.soft(schema.safeParse(response).success).toBe(true);
    }

    const launcherRequest = {
      machineId: 'runner-machine',
      sessionId: principal.sessionId,
      scope: 'machine',
    };
    const launcher = await call(RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT, launcherRequest, authorization);
    expect.soft(launcher).toMatchObject({ protocolVersion: 1, snapshot: {
      sessionId: principal.sessionId, targets: [expect.objectContaining({ cwd: join(workingDirectory, 'web') })],
    } });
    expect.soft(DaemonLocalServiceLauncherSnapshotResponseV1Schema.safeParse(launcher).success).toBe(true);

    for (const [method, request] of [...snapshots, [RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT, launcherRequest]] as const) {
      for (const grant of [undefined, { ...authorization, sessionId: 'sibling-session' }]) {
        expect(await call(method, request, grant)).toMatchObject({
          errorCode: RPC_ERROR_CODES.FORBIDDEN,
          effectAttempted: false,
        });
      }
    }
    expect(await call(RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT,
      { ...launcherRequest, sessionId: 'sibling-session' }, authorization)).toMatchObject({
      errorCode: RPC_ERROR_CODES.FORBIDDEN,
      effectAttempted: false,
    });

    const inventoryEntryId = localServicesRuntime.inventoryRegistry.getSnapshot().entries
      .find((entry) => entry.port === 4317)?.id;
    const siblingInventoryEntryId = localServicesRuntime.inventoryRegistry.getSnapshot().entries
      .find((entry) => entry.port === 4318)?.id;
    expect(inventoryEntryId).toBeTruthy();
    expect(siblingInventoryEntryId).toBeTruthy();
    await expect(handlers.get(RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_OPEN_OR_CREATE)?.({
      machineId: 'runner-machine',
      sessionId: 'sibling-session',
      inventoryEntryId,
    })).rejects.toThrow('runner_local_services_scope_mismatch');
    await expect(handlers.get(RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_OPEN_OR_CREATE)?.({
      machineId: 'sibling-machine',
      sessionId: 'runner-session',
      inventoryEntryId,
    })).rejects.toThrow('runner_local_services_scope_mismatch');
    await expect(handlers.get(RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_OPEN_OR_CREATE)?.({
      machineId: 'runner-machine',
      sessionId: 'runner-session',
      inventoryEntryId: siblingInventoryEntryId,
    })).rejects.toThrow('runner_local_services_scope_mismatch');
    const preview = await handlers.get(RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_OPEN_OR_CREATE)?.({
      machineId: 'runner-machine',
      sessionId: 'runner-session',
      inventoryEntryId,
    });
    expect(preview).toMatchObject({ status: 'created' });

    await expect(handlers.get(RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_STATUS)?.({
      machineId: 'runner-machine',
      sessionId: 'sibling-session',
    })).rejects.toThrow('runner_local_services_scope_mismatch');
    await expect(handlers.get(RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_STATUS)?.({
      machineId: 'runner-machine',
      sessionId: 'runner-session',
    })).resolves.toMatchObject({ snapshot: { sessionId: 'runner-session' } });

    expect(handlers.has(RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_START)).toBe(false);
    expect(handlers.has(RPC_METHODS.DAEMON_LOCAL_SERVICES_ACTIONS_STOP_MANAGED)).toBe(false);
    await registration.dispose();
  });
});
