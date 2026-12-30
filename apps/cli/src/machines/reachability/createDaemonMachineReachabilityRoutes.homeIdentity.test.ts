import type { MachineAdminAccessObservationV1 } from '@happier-dev/protocol/machines/adminAccessV1';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { executeActionOperationActionV1 } from '@happier-dev/protocol/actions/executor/actionOperationActions';
import { ACTION_OPERATION_RPC_METHODS_V2 } from '@happier-dev/protocol/actions/operations/v1';
import type { MachineMetadataFieldPortV1 } from '@happier-dev/protocol/machines/machineMetadataFieldV1';
import { configuration, reloadConfiguration } from '@/configuration';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { registerActionOperationRpcHandlers } from '@/daemon/actionOperations/actionOperationRpcHandlers';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { getLiveSystemTasksRunnerAdapter } from '@/capabilities/systemTasks/liveSystemTasksRunner';
import type { RpcHandler, RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import { registerCapabilitiesHandlers } from '@/rpc/handlers/capabilities';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import { createDaemonMachineReachabilityRoutes, executeDaemonMachineReachabilityAction } from './createDaemonMachineReachabilityRoutes';
import { resolveInstalledMachineEffectCli } from '../adminAccess/machineEffectCli';
import { registerDaemonMachineAdminAccessRpcHandlers } from '@/rpc/handlers/daemonMachineAdminAccess';

const childProcessMock = vi.hoisted(() => ({
  spawn: vi.fn(),
  actualSpawn: null as null | ((...args: unknown[]) => unknown),
}));

vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  childProcessMock.actualSpawn = actual.spawn as unknown as (...args: unknown[]) => unknown;
  return { ...actual, spawn: (...args: unknown[]) => childProcessMock.spawn(...args) };
});

function createLocalRegistrar() {
  const handlers = new Map<string, RpcHandler>();
  const registrar: RpcHandlerRegistrar = {
    registerHandler(method, handler) {
      handlers.set(method, handler);
    },
  };
  const call = async (method: string, payload: unknown, context: RpcHandlerContext) => {
    const handler = handlers.get(method);
    if (!handler) throw new Error(`Missing RPC handler for ${method}`);
    return await handler(payload, context);
  };
  return { registrar, call };
}

function createMetadataPort(initial: Record<string, unknown>): MachineMetadataFieldPortV1 {
  let metadata = { ...initial };
  let metadataVersion = 1;
  return {
    read: async () => ({ status: 'ready', metadata, metadataVersion }),
    compareAndSwap: async input => {
      if (input.expectedMetadataVersion !== metadataVersion) {
        return { status: 'conflict', metadata, metadataVersion };
      }
      metadata = { ...input.metadata };
      metadataVersion += 1;
      return { status: 'applied', metadata, metadataVersion };
    },
  };
}

describe('daemon machine setup operation canonical Home identity projection', () => {
  const localProfileId = 'env_5154fb4f';
  const canonicalHomeId = 'srv_SPRuyYQZAc7evEkoWOI2GA6tc0ctAHB3';
  const foreignHomeId = 'srv_other_home_isolation';
  const machineId = 'machine-home-identity';
  const accountId = 'account-owner';

  it('answers a reachability Ask sudo.password operation on the canonical Home while refusing a foreign Home', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-reachability-home-id-'));
    vi.stubEnv('HAPPIER_HOME_DIR', directory);
    reloadConfiguration();
    const managedCliPath = resolveInstalledMachineEffectCli();
    await mkdir(dirname(managedCliPath), { recursive: true });
    await writeFile(managedCliPath, '#!/bin/sh\nexit 0\n', 'utf8');
    await chmod(managedCliPath, 0o755);
    const installation = await readOrCreateInstallationIdentity();
    const runtime = await createAdmittedPluginRuntimeFixture({
      happyHomeDir: directory,
      controller: pluginReloadController,
      runtimeOptions: { pluginIds: [] },
    });
    const capturedPasswords: string[] = [];
    let taskIdToCancel: string | undefined;

    childProcessMock.spawn.mockImplementation((command: string, args: readonly string[] = [], ...rest: unknown[]) => {
      if (command !== 'sudo') {
        return childProcessMock.actualSpawn!(command, args, ...rest);
      }
      const child = new EventEmitter() as EventEmitter & {
        stdin: PassThrough; stdout: PassThrough; stderr: PassThrough; kill: () => boolean; pid: number;
      };
      child.pid = 999_999;
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      let closed = false;
      const finish = (code: number) => {
        if (closed) return;
        closed = true;
        child.stdout.end();
        child.stderr.end();
        child.emit('exit', code, null);
        child.emit('close', code, null);
      };
      child.kill = () => { finish(1); return true; };
      const promptFlagIndex = args.indexOf('-p');
      const promptSentinel = promptFlagIndex >= 0 ? args[promptFlagIndex + 1] : undefined;
      if (promptSentinel) {
        const renderedPrompt = promptSentinel.replace('%p', 'ops.admin');
        queueMicrotask(() => { child.stderr.write(renderedPrompt.endsWith('\n') ? renderedPrompt : `${renderedPrompt}\n`); });
      }
      let stdinText = '';
      child.stdin.on('data', chunk => {
        stdinText += String(chunk);
        const nl = stdinText.indexOf('\n');
        if (nl >= 0) {
          const password = stdinText.slice(0, nl);
          if (password) capturedPasswords.push(password);
          finish(1);
        }
      });
      child.stdin.on('end', () => { finish(1); });
      return child;
    });

    const ingressAbort = new AbortController();
    let pending: Promise<unknown> | undefined;

    onTestFinished(async () => {
      ingressAbort.abort();
      if (taskIdToCancel) await getLiveSystemTasksRunnerAdapter().cancel({ taskId: taskIdToCancel });
      await pending?.catch(() => undefined);
      await runtime.dispose();
      childProcessMock.spawn.mockReset();
      vi.unstubAllEnvs();
      reloadConfiguration();
      await rm(directory, { recursive: true, force: true });
    });

    const operations = createHostActionOperationRuntime({
      serverId: localProfileId,
      machineId,
      custodyBinding: { serverId: localProfileId, installationId: installation.installationId },
      resolveAccountId: async () => accountId,
    });
    const { registrar, call } = createLocalRegistrar();
    registerActionOperationRpcHandlers(registrar, operations.handlers);
    registerCapabilitiesHandlers(registrar, {
      filesystemEffectAdmission: createFilesystemEffectAdmission({
        readAgentIsolation: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }),
        resolveHomeServerIdentityId: async () => canonicalHomeId,
        resolveHostIdentity: async () => ({
          custodianAccountId: accountId,
          machineId,
          installationId: installation.installationId,
        }),
      }),
    });

    const target = { serverId: localProfileId, machineId, installationId: installation.installationId, custodianAccountId: accountId };
    const port = createMetadataPort({
      adminAccess: { version: 1, mode: 'ask', administratorUsername: 'ops.admin' },
    });
    const observation: MachineAdminAccessObservationV1 = {
      version: 1,
      observedAt: Date.now(),
      daemonUid: 1000,
      daemonUsername: 'happier',
      daemonIdentity: 'nonRoot' as const,
      rootEquivalentGroups: [] as string[],
      passwordlessSudoToRoot: 'denied' as const,
      managedDropIn: 'absent' as const,
      tailscaledOperator: { authorization: 'unavailable' as const },
    };
    const routes = createDaemonMachineReachabilityRoutes({
      target: () => target,
      homeIdentity: () => canonicalHomeId,
      agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
      adminAccess: {
        observer: {
          read: () => null,
          readDaemonIdentity: async () => ({
            daemonUsername: observation.daemonUsername,
            daemonPrimaryGroup: observation.daemonPrimaryGroup ?? null,
          }),
          inspect: async () => ({
            observation,
            checkedAt: 1,
          }),
        },
      },
      getMachineClient: () => ({
        updateDaemonState: async () => 'published',
        resolveMachineSetupRuntime: async () => null,
        callConnectedClientRpc: async () => { throw new Error('unused'); },
        isMachineControlRegistrationReady: () => true,
      }),
    });

    const admission = {
      machineId,
      installationId: installation.installationId,
      custodianAccountId: accountId,
      actorAccountId: accountId,
      role: 'manage' as const,
      encryptionMode: 'plain' as const,
    };
    const ingress: RpcHandlerContext = {
      signal: ingressAbort.signal,
      callerAuthority: 'present_user',
      transportRequestId: 'reachability-check-req-1',
      machineAdmission: admission,
      verifyMachineAdmissionCurrent: async () => true,
    };

    pending = operations.observeExecution({
      actionId: 'machines.reachability.inspect',
      input: { serverId: canonicalHomeId, machineId, reviewCurrentPosture: true },
      rpcContext: ingress,
      execute: async opContext => {
        const result = await executeDaemonMachineReachabilityAction(
          { ...routes, captureMetadataPort: () => port },
          {
            actionId: 'machines.reachability.inspect',
            input: { serverId: canonicalHomeId, machineId, reviewCurrentPosture: true },
            context: {
              surface: 'cli',
              authority: 'present_user',
              actionRequestId: 'reachability-check-req-1',
              signal: opContext.signal,
              operationAcceptance: opContext.operationAcceptance,
              operationOwnerUpdate: opContext.operationOwnerUpdate,
              operationProgress: opContext.operationProgress,
            },
          },
          ingress,
        );
        return { ok: true, result };
      },
    });

    let held: ReturnType<typeof operations.store.list>['items'][number] | undefined;
    await vi.waitFor(() => {
      const list = operations.store.list({ accountId, machineId });
      held = list.items.find(item => item.domainRef?.kind === 'machineSetup' && item.domainRef.setupTask?.prompt?.kind === 'sudo.password');
      expect(held).toBeDefined();
    }, { timeout: 10_000 });

    if (!held || held.domainRef?.kind !== 'machineSetup' || !held.domainRef.setupTask?.prompt) {
      throw new Error('Expected retained sudo.password operation');
    }
    taskIdToCancel = held.domainRef.setupTask.id;

    const transport = (request: Readonly<{ method: string; payload: unknown }>) =>
      call(request.method, request.payload, {
        signal: new AbortController().signal,
        callerAuthority: 'present_user',
        machineAdmission: admission,
        verifyMachineAdmissionCurrent: async () => true,
      });

    // Cross-Home isolation: a different Home MUST still be refused before password use.
    const foreignResult = await executeActionOperationActionV1({
      actionId: 'action.operations.task.respond',
      input: {
        serverId: foreignHomeId,
        machineId,
        operationId: held.operationId,
        taskId: held.domainRef.setupTask.id,
        prompt: held.domainRef.setupTask.prompt,
        answer: { password: 'secret-one-use-password' },
      },
      context: { surface: 'cli', expectedAccountId: accountId },
      transport,
    });
    expect(foreignResult).toMatchObject({ ok: false, errorCode: 'action_operation_unavailable' });
    expect(capturedPasswords).toEqual([]);

    // Same canonical Home (srv_*) MUST succeed even though target.serverId is local profile env_5154fb4f.
    const canonicalResult = await executeActionOperationActionV1({
      actionId: 'action.operations.task.respond',
      input: {
        serverId: canonicalHomeId,
        machineId,
        operationId: held.operationId,
        taskId: held.domainRef.setupTask.id,
        prompt: held.domainRef.setupTask.prompt,
        answer: { password: 'secret-one-use-password' },
      },
      context: { surface: 'cli', expectedAccountId: accountId },
      transport,
    });
    expect(canonicalResult).toEqual({ kind: 'answered' });
    await pending;
    expect(capturedPasswords).toEqual(['secret-one-use-password']);
    expect(held.domainRef.serverId).toBe(canonicalHomeId);
  });

  it('answers an adminAccess Ask sudo.password operation on the canonical Home while refusing a foreign Home', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-admin-home-id-'));
    vi.stubEnv('HAPPIER_HOME_DIR', directory);
    reloadConfiguration();
    const installation = await readOrCreateInstallationIdentity();
    const capturedPasswords: string[] = [];
    let taskIdToCancel: string | undefined;

    let pending: Promise<unknown> | undefined;

    onTestFinished(async () => {
      if (taskIdToCancel) await getLiveSystemTasksRunnerAdapter().cancel({ taskId: taskIdToCancel });
      await pending?.catch(() => undefined);
      vi.unstubAllEnvs();
      reloadConfiguration();
      await rm(directory, { recursive: true, force: true });
    });

    const operations = createHostActionOperationRuntime({
      serverId: localProfileId,
      machineId,
      custodyBinding: { serverId: localProfileId, installationId: installation.installationId },
      resolveAccountId: async () => accountId,
    });
    const { registrar, call } = createLocalRegistrar();
    registerActionOperationRpcHandlers(registrar, operations.handlers);
    registerCapabilitiesHandlers(registrar, {
      filesystemEffectAdmission: createFilesystemEffectAdmission({
        readAgentIsolation: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }),
        resolveHomeServerIdentityId: async () => canonicalHomeId,
        resolveHostIdentity: async () => ({
          custodianAccountId: accountId,
          machineId,
          installationId: installation.installationId,
        }),
      }),
    });

    const ask = { version: 1 as const, mode: 'ask' as const, administratorUsername: 'ops.admin' };
    const preauthorized = { version: 1 as const, mode: 'preauthorized' as const };
    const port = createMetadataPort({ adminAccess: ask });
    const target = { serverId: localProfileId, machineId, installationId: installation.installationId, custodianAccountId: accountId };
    const observation: MachineAdminAccessObservationV1 = {
      version: 1,
      observedAt: Date.now(),
      daemonUid: 1000,
      daemonUsername: 'happier',
      daemonIdentity: 'nonRoot' as const,
      rootEquivalentGroups: [] as string[],
      passwordlessSudoToRoot: 'denied' as const,
      managedDropIn: 'absent' as const,
      tailscaledOperator: { authorization: 'unavailable' as const },
    };

    registerDaemonMachineAdminAccessRpcHandlers(registrar, {
      target: () => target,
      homeIdentity: () => canonicalHomeId,
      observer: {
        read: () => observation,
        readDaemonIdentity: async () => ({ ...observation, daemonPrimaryGroup: observation.daemonPrimaryGroup ?? null }),
        inspect: async () => ({ observation, checkedAt: 1 }),
      },
      captureMetadataPort: () => port,
      runActionOperation: operations.runActionOperation,
      reconcile: async input => {
        const answer = await input.prompt?.({
          kind: 'sudo.password',
          message: 'Administrator password',
          data: {
            machineId: input.machineId,
            installationId: input.installationId,
            operationId: input.operationId,
            administratorUsername: 'ops.admin',
          },
        });
        if (answer && typeof answer === 'object' && 'password' in answer && typeof answer.password === 'string') {
          capturedPasswords.push(answer.password);
          return { outcome: 'applied', observation: { ...observation, managedDropIn: 'valid' } };
        }
        return { outcome: 'not_applied', reasonCode: 'cancelled' };
      },
    });

    const admission = {
      machineId,
      installationId: installation.installationId,
      custodianAccountId: accountId,
      actorAccountId: accountId,
      role: 'manage' as const,
      encryptionMode: 'plain' as const,
    };

    pending = call(RPC_METHODS.MACHINE_ADMIN_ACCESS_SET, {
      serverId: canonicalHomeId,
      machineId,
      expectedMetadataVersion: 1,
      expectedAdminAccess: ask,
      adminAccess: preauthorized,
      comparison: 'field',
    }, {
      signal: new AbortController().signal,
      transportRequestId: 'admin-access-home-id-req-1',
      callerAuthority: 'present_user',
      machineAdmission: admission,
      verifyMachineAdmissionCurrent: async () => true,
    });

    let held: ReturnType<typeof operations.store.list>['items'][number] | undefined;
    await vi.waitFor(() => {
      const list = operations.store.list({ accountId, machineId });
      held = list.items.find(item => item.domainRef?.kind === 'machineSetup' && item.domainRef.setupTask?.prompt?.kind === 'sudo.password');
      expect(held).toBeDefined();
    }, { timeout: 10_000 });

    if (!held || held.domainRef?.kind !== 'machineSetup' || !held.domainRef.setupTask?.prompt) {
      throw new Error('Expected retained adminAccess sudo.password operation');
    }
    taskIdToCancel = held.domainRef.setupTask.id;

    const transport = (request: Readonly<{ method: string; payload: unknown }>) =>
      call(request.method, request.payload, {
        signal: new AbortController().signal,
        callerAuthority: 'present_user',
        machineAdmission: admission,
        verifyMachineAdmissionCurrent: async () => true,
      });

    // Cross-Home isolation: foreign Home MUST still be refused before password use.
    const foreignResult = await executeActionOperationActionV1({
      actionId: 'action.operations.task.respond',
      input: {
        serverId: foreignHomeId,
        machineId,
        operationId: held.operationId,
        taskId: held.domainRef.setupTask.id,
        prompt: held.domainRef.setupTask.prompt,
        answer: { password: 'admin-secret-password' },
      },
      context: { surface: 'cli', expectedAccountId: accountId },
      transport,
    });
    expect(foreignResult).toMatchObject({ ok: false, errorCode: 'action_operation_unavailable' });
    expect(capturedPasswords).toEqual([]);

    // Same canonical Home (srv_*) MUST succeed even though target.serverId is local profile env_5154fb4f.
    const canonicalResult = await executeActionOperationActionV1({
      actionId: 'action.operations.task.respond',
      input: {
        serverId: canonicalHomeId,
        machineId,
        operationId: held.operationId,
        taskId: held.domainRef.setupTask.id,
        prompt: held.domainRef.setupTask.prompt,
        answer: { password: 'admin-secret-password' },
      },
      context: { surface: 'cli', expectedAccountId: accountId },
      transport,
    });
    expect(canonicalResult).toEqual({ kind: 'answered' });
    const settled = await pending;
    expect(settled).toMatchObject({ status: 'applied', effect: { outcome: 'applied' } });
    expect(capturedPasswords).toEqual(['admin-secret-password']);
    expect(held.domainRef.serverId).toBe(canonicalHomeId);

    // Also verify GET returns canonical Home id in domainRef.
    const fetched = await transport({ method: ACTION_OPERATION_RPC_METHODS_V2.get, payload: { operationId: held.operationId } });
    expect(fetched).toMatchObject({ kind: 'found', operation: { domainRef: { kind: 'machineSetup', serverId: canonicalHomeId } } });
  });
});
