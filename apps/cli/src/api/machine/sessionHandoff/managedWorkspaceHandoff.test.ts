import { access, copyFile, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createActionExecutor, FeaturesResponseSchema } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { computeWorkspaceSyncPolicyDigest } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createTrackedSessionHandoffCoordinator } from '@/daemon/actionOperations/createTrackedSessionHandoffCoordinator';
import { resolvePreparedSessionDirectory } from '@/daemon/startup/resolvePreparedSessionDirectory';
import { createSessionHandoffPrepareTargetJobStore } from '@/session/handoff/prepare/sessionHandoffPrepareTargetJobStore';
import { resolveSessionHandoffSourceAuthority } from '@/session/handoff/resolveSessionHandoffSourceAuthority';
import { registerPrivateSpawnSessionRpcHandlers } from '@/rpc/handlers/sessionLifecycle';
import { createSpawnNewSessionLifecycleActionHandler } from '@/session/actions/lifecycle/createSpawnNewSessionLifecycleActionHandler';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { createManagedSessionDirectories } from '@/session/creation/managedSessionDirectories';
import { createSessionHandoffSourceExportStore } from '@/session/handoff/state/sessionHandoffSourceExportStore';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { registerMachineSessionHandoffRpcHandlers } from './handlers';
import type { HandoffPayloadTransport } from './prepareTransport';

const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: ['local-only.txt'], extraIncludePatterns: [] };
const workspaceAction = { kind: 'copy_once' as const, contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) } };
const features = FeaturesResponseSchema.parse({
  features: { sessions: { enabled: true, handoff: { enabled: true } }, machines: { enabled: true, transfer: { enabled: true } } },
  capabilities: {},
});

describe('managed workspace handoff through real source and target owners', () => {
  let runtimeLease: PluginRuntimeRegistryLease | null = null;
  beforeAll(async () => {
    runtimeLease = await pluginReloadController.acquireRuntimeRegistry({
      resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({ pluginIds: [] }),
    });
  });
  afterAll(async () => { await runtimeLease?.release(); await pluginReloadController.shutdown(); });
  it('copies A to B to a new A allocation, resolves the returned path, and deletes only local Session allocations', async () => {
    const machineA = await mkdtemp(join(tmpdir(), 'happier-managed-machine-a-'));
    const machineB = await mkdtemp(join(tmpdir(), 'happier-managed-machine-b-'));
    try {
      const ownerA = createManagedSessionDirectories({ activeServerDir: machineA });
      const ownerB = createManagedSessionDirectories({ activeServerDir: machineB });
      const originalA = await ownerA.materializeForFreshSpawn({ sessionCreationTag: 'source' });
      await ownerA.bind({ allocationId: originalA.allocationId, sessionId: 'session' });
      await writeFile(join(originalA.directory, 'notes.txt'), 'from A');
      await writeFile(join(originalA.directory, 'local-only.txt'), 'stay on A');

      const transfer = async (sourceRoot: string, targetRoot: string, sourcePath: string, operationId: string,
        directoryKind: 'managed' | 'path' = 'managed') => {
        const sourceMachine = new RpcHandlerManager({ scopePrefix: 'source', localMachineId: 'source', encryptionMode: 'plain', logger: () => {} });
        const targetMachine = new RpcHandlerManager({ scopePrefix: 'target', localMachineId: 'target', encryptionMode: 'plain', logger: () => {} });
        const managedDirectory = directoryKind === 'managed' ? { v: 1 as const, kind: directoryKind } : undefined;
        const metadata = { machineId: 'source', path: sourcePath,
          ...(managedDirectory ? { sessionDirectoryV1: managedDirectory } : {}) };
        let resumed: Readonly<{ sessionId: string; directory: string; directoryKind: string; providerSessionId: string }> | undefined;
        let sourceStopped = false;
        // The peer transport reads from the source's real, on-disk export.
        const peer: HandoffPayloadTransport = {
          strategy: 'direct_peer',
          release: async () => {},
          requestPayload: async ({ transferId, destinationPath }) => {
            const persisted = await createSessionHandoffSourceExportStore({ activeServerDir: sourceRoot }).load(`handoff_${operationId}`);
            const file = persisted?.agentBundle?.transferId === transferId ? persisted.agentBundle
              : persisted?.workspaceSeed?.files[transferId];
            if (!file) throw new Error('Network source rejected the requested transfer');
            await copyFile(file.filePath, destinationPath);
          },
        };
        const unexpectedWorkspaceSync = async (): Promise<never> => { throw new Error('Private folders should use the existing seed transfer'); };
        const coordinate = createTrackedSessionHandoffCoordinator({
          expectedAccountServerId: 'home',
          readCredentials: async () => ({ token: 'token', encryption: null }),
          resolveSource: async credentials => resolveSessionHandoffSourceAuthority({
            credentials,
            accountEncryptionMode: 'plain',
            rawSession: { machineId: 'source', metadata: JSON.stringify(metadata), metadataLayoutVersion: 0, ownerMetadata: null, encryptionMode: 'plain' },
          }),
          callMachine: async ({ machineId, method, request, signal, reattachOnReconnect }) => {
            const machine = machineId === 'target' ? targetMachine : sourceMachine;
            let observation = request;
            for (;;) {
              const reply = await machine.invokeLocal(method, observation, { ...(signal ? { signal } : {}) });
              if (typeof reattachOnReconnect !== 'object' || reattachOnReconnect.onResult?.(reply) !== false) return reply;
              observation = reattachOnReconnect.readRequest?.() ?? request;
            }
          },
          workspaceSyncAdapter: { prepare: unexpectedWorkspaceSync, prepareBetween: unexpectedWorkspaceSync,
            finalize: unexpectedWorkspaceSync, commit: unexpectedWorkspaceSync, abort: unexpectedWorkspaceSync },
        });
        registerMachineSessionHandoffRpcHandlers({
          rpcHandlerManager: sourceMachine, localMachineId: 'source',
          runtimeConfig: { activeServerDir: sourceRoot }, runtimeDependencies: { createUuid: () => operationId },
          coordinateSessionHandoff: coordinate,
          loadSessionMetadata: async () => metadata,
          resolveServerFeaturesSnapshot: () => ({ status: 'ready', features }),
          stopSessionForHandoff: async () => { sourceStopped = true; return 'stopped'; },
          exportSessionBundle: async () => ({ targetPath: sourcePath,
            agentBundle: { agentId: 'claude', remoteSessionId: 'native-source', transcriptBase64: 'e30K' },
          }),
        });
        registerPrivateSpawnSessionRpcHandlers({
          rpcHandlerManager: targetMachine,
          handoffTargetResume: { prepareJobStore: createSessionHandoffPrepareTargetJobStore({ activeServerDir: targetRoot }), machineId: 'target' },
          spawnLifecycleHandler: createSpawnNewSessionLifecycleActionHandler({
            awaitAgentSessionOpen: async ({ sessionId }) => {
              if (!resumed) throw new Error('Expected the Agent launch before observing its open');
              return { status: 'opened', request: { kind: 'resume', sessionId, cwd: resumed.directory,
                providerSessionId: resumed.providerSessionId } };
            },
            stopSession: async () => true,
            spawnSession: async options => {
              const sessionId = options.existingSessionId;
              const providerSessionId = options.resume;
              if (!sessionId || !providerSessionId) throw new Error('Expected to resume the same Session with imported Agent state');
              const { directory, directoryKind: launchDirectoryKind } = resolvePreparedSessionDirectory({
                options, normalizedExistingSessionId: sessionId, existingSessionWorkspacePath: sourcePath,
                ownerMetadata: { v: 1, workspace: { path: sourcePath,
                  ...(managedDirectory ? { sessionDirectoryV1: managedDirectory } : {}) } },
              });
              if (launchDirectoryKind === 'managed') {
                expect(await createManagedSessionDirectories({ activeServerDir: targetRoot }).prepareForSpawn({
                  existingSessionId: sessionId, directory,
                })).toMatchObject({ ok: true, directory });
              }
              resumed = { sessionId, directory, directoryKind: launchDirectoryKind ?? 'path', providerSessionId };
              return { type: 'success', sessionId };
            },
          }),
        });
        registerMachineSessionHandoffRpcHandlers({
          rpcHandlerManager: targetMachine, localMachineId: 'target',
          runtimeConfig: { activeServerDir: targetRoot },
          resolveServerFeaturesSnapshot: () => ({ status: 'ready', features }),
          acquirePayloadTransport: async () => peer,
          importSessionBundle: async (_bundle, targetPath) => ({ remoteSessionId: 'native-target',
            directSource: { kind: 'claudeConfig', configDir: join(targetRoot, 'native-config') },
            resume: { directory: targetPath, agent: 'claude', agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
              resume: 'native-target', transcriptStorage: 'persisted', approvedNewDirectoryCreation: true },
          }),
        });
        const executor = createActionExecutor({
          ...createUnavailableActionTransportDeps(),
          sessionHandoffTargetReplacementApprovalPreflight: async ({ targetPath }) => {
            // The target cannot inspect an existing path when none was chosen.
            if (targetPath) throw new Error('Unexpected caller-selected path');
            return { type: 'error', result: { ok: false, errorCode: 'invalid_input', error: 'invalid_input' } };
          },
          sessionHandoffStart: async (request, context) =>
            sourceMachine.invokeLocal(RPC_METHODS.DAEMON_SESSION_HANDOFF_START_V3, request, {
              localActionContext: { actionRequestId: context?.actionRequestId ?? operationId },
              verifiedPeerAuthority: 'present_user',
            }),
        });
        const result = await executor.execute('session.handoff', {
          sessionId: 'session', targetMachineId: 'target', stateTransfer: 'transfer', workspaceAction,
        }, { surface: 'ui', authority: 'present_user', actionRequestId: operationId });
        if (directoryKind === 'path') {
          expect(result).toMatchObject({ ok: false, errorCode: 'invalid_input' });
          expect(sourceStopped).toBe(false);
          expect(resumed).toBeUndefined();
          return '';
        }
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: { status: 'completed' } } });
        const directory = resumed!.directory;
        await expect(access(join(directory, 'local-only.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
        expect(result).toMatchObject({ result: { workspace: { kind: 'copied', operationId } } });
        expect(resumed).toMatchObject({ sessionId: 'session', directoryKind: 'managed' });
        expect(directory.startsWith(join(targetRoot, 'session-directories'))).toBe(true);
        return directory;
      };

      const directoryB = await transfer(machineA, machineB, originalA.directory, 'a_to_b');
      expect(await readFile(join(directoryB, 'notes.txt'), 'utf8')).toBe('from A');
      await writeFile(join(directoryB, 'notes.txt'), 'continued on B');
      const returnedA = await transfer(machineB, machineA, directoryB, 'b_to_a');
      expect(returnedA).not.toBe(originalA.directory);
      expect(await readFile(join(returnedA, 'notes.txt'), 'utf8')).toBe('continued on B');
      expect(await readFile(join(originalA.directory, 'notes.txt'), 'utf8')).toBe('from A');
      await transfer(machineA, machineB, originalA.directory, 'ordinary_path', 'path');
      expect(await ownerA.resolveForSession({ sessionId: 'session', path: returnedA })).toMatchObject({ ok: true, directory: returnedA });
      await ownerA.removeForSession({ sessionId: 'session', stopSession: async () => ({ status: 'stopped' }) });
      await expect(access(originalA.directory)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(access(returnedA)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await readFile(join(directoryB, 'notes.txt'), 'utf8')).toBe('continued on B');
      await ownerB.removeForSession({ sessionId: 'session', stopSession: async () => ({ status: 'stopped' }) });
      await expect(access(directoryB)).rejects.toMatchObject({ code: 'ENOENT' });
      const emptyA = await ownerA.materializeForFreshSpawn({ sessionCreationTag: 'empty' });
      await ownerA.bind({ allocationId: emptyA.allocationId, sessionId: 'session' });
      const emptyB = await transfer(machineA, machineB, emptyA.directory, 'empty_a_to_b');
      expect(await readdir(emptyB)).toEqual([]);
      expect(await readdir(emptyA.directory)).toEqual([]);
    } finally { await rm(machineA, { recursive: true, force: true }); await rm(machineB, { recursive: true, force: true }); }
  });
});
