import { describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { BugReportMachineDiagnosticsSnapshotSchema } from '@happier-dev/protocol/bugs/reports/machineDiagnostics';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { normalizeActionsSettingsV1, setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';

import { registerMachineDiagnosticsRpcHandlers } from './rpcHandlers.diagnostics';
import { RpcHandlerManager } from '../rpc/RpcHandlerManager';
import type { RpcHandler, RpcHandlerContext } from '../rpc/types';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { configuration } from '@/configuration';
import { writeAccountChangesCursor, writeDaemonState } from '@/persistence';
import { readBugReportLogTail } from '@/diagnostics/bugReportMachineDiagnostics';
import { projectIdentityFreeMachineDiagnostics } from '@/diagnostics/identityFreeMachineDiagnostics';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { mergeSessionMetadataForStartup } from '@/agent/runtime/mergeSessionMetadataForStartup';
import { captureSessionLaunchControlMetadata, createSessionMetadata } from '@/agent/runtime/createSessionMetadata';
import { bindHostedSessionId, runAddedHostedSession, runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { bindProcessLogger, Logger, logger } from '@/ui/logger';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import * as machineRpc from '@/session/transport/rpc/machineRpc';

type Handler = (data: unknown, context?: RpcHandlerContext) => Promise<unknown> | unknown;

function createRpcHandlerManager(): { handlers: Map<string, Handler>; registerHandler: (method: string, handler: Handler) => void } {
  const handlers = new Map<string, Handler>();
  return {
    handlers,
    registerHandler(method, handler) {
      handlers.set(method, handler);
    },
  };
}

describe('registerMachineDiagnosticsRpcHandlers', () => {
  it('reads the selected hosted Session log across switches and reopen', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'happier-session-log-view-' }, async ({ homeDir }) => {
      const processPath = join(configuration.logsDir, 'runner.log');
      const restoreLogger = bindProcessLogger(new Logger({ logFilePath: processPath, pruneCurrentProcessLogs: false }));
      const manager = createRpcHandlerManager();
      registerMachineDiagnosticsRpcHandlers({
        rpcHandlerManager: manager as unknown as RpcHandlerManager,
        filesystemEffectAdmission: createFilesystemEffectAdmission({
          resolveHomeServerIdentityId: async () => 'home',
          readAgentIsolation: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }),
        }),
      });
      const owner: RpcHandlerContext = { signal: new AbortController().signal, callerAuthority: 'present_user',
        machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'machine',
          installationId: 'installation', role: 'manage', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true };
      const guest: RpcHandlerContext = { ...owner, machineAdmission: { ...owner.machineAdmission!,
        actorAccountId: 'guest', role: 'use' } };
      const read = async (path: string | undefined, context = owner) =>
        manager.handlers.get(RPC_METHODS.DAEMON_SESSION_LOG_TAIL)!({ path }, context);
      const publishLogPath = () => createSessionMetadata({
        flavor: 'codex', machineId: 'machine', directory: homeDir,
        launchControlMetadata: captureSessionLaunchControlMetadata(),
      }).metadata;
      const runHosted = (sessionId: string, label: string) => runAddedHostedSession({
        environment: { HAPPIER_LOG_LEVEL: 'info' }, workingDirectory: homeDir, end: () => {},
      }, async () => {
        logger.infoFile(`${label} startup`);
        const path = publishLogPath();
        bindHostedSessionId(sessionId);
        await Promise.resolve();
        logger.infoFile(`${label} first line
${label} continuation`);
        logger.appendPluginInvocationLogRecord({ message: `${label} invocation` });
        logger.fatal(new Error(`${label} fatal diagnostic`));
        return path;
      });
      try {
        logger.infoFile('shared host startup');
        const [ownerMetadata, guestMetadata] = await Promise.all([
          runHosted('owner-session', 'owner fixture'), runHosted('guest-session', 'guest fixture'),
        ]);
        const { sessionLogPath: ownerPath } = ownerMetadata;
        const { sessionLogPath: guestPath } = guestMetadata;
        await expect(read(ownerPath, guest)).resolves.toMatchObject({ success: false });
        await expect(read(guestPath, guest)).resolves.not.toHaveProperty('tail');
        const guestView = await read(guestPath);
        expect(guestView).toMatchObject({ success: true, tail: expect.stringContaining('guest fixture startup') });
        expect(guestView).toHaveProperty('tail', expect.stringContaining('guest fixture continuation'));
        expect(guestView).not.toHaveProperty('tail', expect.stringContaining('owner fixture'));
        expect(guestView).not.toHaveProperty('tail', expect.stringContaining('shared host startup'));
        expect(guestView).toHaveProperty('tail', expect.stringContaining('guest fixture invocation'));
        expect(guestView).toHaveProperty('tail', expect.stringContaining('guest fixture fatal diagnostic'));
        const ownerView = await read(ownerPath);
        expect(ownerView).toMatchObject({ success: true, tail: expect.stringContaining('owner fixture startup') });
        expect(ownerView).not.toHaveProperty('tail', expect.stringContaining('guest fixture'));
        await expect(read(guestPath)).resolves.toEqual(guestView);

        await expect(read(guestPath, {
          ...guest, machineAdmission: { ...guest.machineAdmission!, role: 'manage' },
        })).resolves.toEqual(guestView);

        const reopenedMetadata = mergeSessionMetadataForStartup({
          current: guestMetadata,
          next: await runHosted('guest-session', 'reopened fixture'),
          mode: 'attach',
          nowMs: Date.now(),
        });
        const reopened = await read(reopenedMetadata.sessionLogPath);
        expect(reopened).toMatchObject({ success: true, tail: expect.stringContaining('reopened fixture startup') });
        expect(reopened).not.toHaveProperty('tail', expect.stringContaining('guest fixture'));
        await expect(read(ownerPath)).resolves.toEqual(ownerView);

        const standalonePath = runInHostedSessionScope({ environment: { HAPPIER_LOG_LEVEL: 'info' } }, () => {
          bindHostedSessionId('standalone-session');
          logger.infoFile('standalone fixture');
          logger.flushSync();
          return publishLogPath().sessionLogPath;
        });
        expect(standalonePath).toBe(processPath);
        const standalone = await read(standalonePath);
        expect(standalone).toMatchObject({ success: true, tail: expect.stringContaining('standalone fixture') });
        expect(standalone).not.toHaveProperty('tail', expect.stringContaining('guest fixture'));
      } finally {
        restoreLogger();
      }
    });
  });

  it('refreshes redacted Doctor status through the Agent Action on the exact admitted Machine', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'happier-agent-doctor-' }, async ({ homeDir }) => {
      const doctor = 'machines.doctor.snapshot';
      const privateIdentity = 'private-doctor-account';
      await writeAccountChangesCursor(privateIdentity, 3);
      await mkdir(configuration.logsDir, { recursive: true });
      const logPath = join(configuration.logsDir, 'private-doctor.log');
      await writeFile(logPath, 'PRIVATE_DOCTOR_LOG_BYTES');

      const manager = new RpcHandlerManager({ scopePrefix: 'target', encryptionMode: 'plain' });
      registerMachineDiagnosticsRpcHandlers({ rpcHandlerManager: manager,
        filesystemEffectAdmission: createFilesystemEffectAdmission({ resolveHomeServerIdentityId: async () => 'home',
          readAgentIsolation: () => ({ enabled: false, status: { kind: 'disabled' as const }, workspaceRoots: [] }) }) });
      const receivingAdmission: RpcHandlerContext = { signal: new AbortController().signal, callerAuthority: 'account_automation',
        machineAdmission: { actorAccountId: 'requester', custodianAccountId: privateIdentity, machineId: 'target',
          installationId: 'installation', role: 'use', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true };
      const token = `header.${Buffer.from(JSON.stringify({ sub: 'requester' })).toString('base64url')}.signature`;
      const credentials = { token, encryption: null };
      const executor = createActionExecutor(createCliActionDeps({ token, credentials, sessionId: 'cli-global',
        mode: 'plain', ctx: null, serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://doctor-home.test' }));
      const settings = setActionApprovalOverride({ settings: normalizeActionsSettingsV1({}), actionId: doctor,
        surface: 'agent', approvalRequired: false });
      const context = { surface: 'agent' as const, authority: 'account_automation' as const, serverId: 'home',
        externalActionTarget: { kind: 'machine' as const, machineId: 'target' }, actionsSettings: settings };
      let ingress: RpcHandlerContext | undefined = receivingAdmission;
      let legacyDaemon = false;
      // The authenticated network hop is the boundary. Keep the Action executor,
      // receiving registrar and Doctor inventory builder real.
      const transport = vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async request => {
        expect(request.credentials).toEqual(credentials);
        expect(request.machineId).toBe('target');
        expect(request.method).toBe(doctor);
        if (legacyDaemon && request.request && typeof request.request === 'object' && 'scope' in request.request) {
          return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
        }
        return await manager.invokeLocal(doctor, request.request, { rpcContext: ingress });
      });
      try {
        writeDaemonState({ pid: process.pid, httpPort: 1, startedAt: 1, startedWithCliVersion: 'fixture',
          daemonLogPath: logPath, machineControlReady: false });
        const first = await executor.execute(doctor, { machineId: 'target', serverId: 'home' }, context);
        expect(first, first.ok ? undefined : first.errorCode).toMatchObject({ ok: true, result: { daemon: { running: true, healthy: false } } });
        for (const privateValue of [privateIdentity, homeDir, 'PRIVATE_DOCTOR_LOG_BYTES']) {
          expect(JSON.stringify(first)).not.toContain(privateValue);
        }
        expect(first).toHaveProperty('result.doctorSnapshot.settings.knownAccountIds', []);
        expect(first).not.toHaveProperty('result.daemon.pid');
        expect(first).not.toHaveProperty('result.doctorSnapshot.installations');
        await expect(manager.invokeLocal(doctor, { machineId: 'target', serverId: 'home' }, { rpcContext: receivingAdmission }))
          .resolves.not.toHaveProperty('doctorSnapshot');
        legacyDaemon = true;
        const legacy = await executor.execute(doctor, { machineId: 'target', serverId: 'home' }, context);
        expect(legacy).toMatchObject({ ok: true, result: { daemon: { running: true, healthy: false } } });
        expect(legacy).not.toHaveProperty('result.doctorSnapshot');
        legacyDaemon = false;

        writeDaemonState({ pid: process.pid, httpPort: 1, startedAt: 1, startedWithCliVersion: 'fixture', daemonLogPath: logPath });
        await expect(executor.execute(doctor, { machineId: 'target', serverId: 'home' }, context))
          .resolves.toMatchObject({ ok: true, result: { daemon: { running: true, healthy: null } } });
        await expect(executor.execute(doctor, { machineId: 'another', serverId: 'home' }, context))
          .resolves.toMatchObject({ ok: false, errorCode: 'machine_target_mismatch' });
        await expect(executor.execute(doctor, { machineId: 'target', serverId: 'other-home' }, context))
          .resolves.toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });

        ingress = { ...receivingAdmission, machineAdmission: { ...receivingAdmission.machineAdmission!, machineId: 'peer' } };
        await expect(executor.execute(doctor, { machineId: 'target', serverId: 'home' }, context))
          .resolves.toMatchObject({ ok: false, errorCode: 'machine_target_mismatch' });
        ingress = undefined;
        await expect(executor.execute(doctor, { machineId: 'target', serverId: 'home' }, context))
          .resolves.toMatchObject({ ok: false, errorCode: 'machine_access_denied' });
      } finally {
        transport.mockRestore();
      }
    });
  });

  it('admits one three-log recipe once without rechecking authority between finite reads', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'happier-diagnostic-one-admission-' }, async ({ homeDir }) => {
      const { writeSessionMarker } = await import('@/daemon/sessionRegistry');
      const providerHome = join(homeDir, 'codex');
      const vendorId = '019e7cfd-2e3d-74f0-be76-b7459424f0a8';
      const directory = join(providerHome, 'sessions', '2026', '10', '30');
      await mkdir(directory, { recursive: true });
      await mkdir(configuration.logsDir, { recursive: true });
      const daemonLogPath = join(configuration.logsDir, 'daemon.log');
      const sessionLogPath = join(configuration.logsDir, 'session.log');
      await writeFile(daemonLogPath, 'DAEMON_BODY');
      await writeFile(sessionLogPath, 'SESSION_BODY');
      await writeFile(join(directory, `rollout-2026-10-30T10-00-00-${vendorId}.jsonl`), 'PROVIDER_BODY');
      writeDaemonState({ pid: process.pid, httpPort: 1, startedAt: 1, startedWithCliVersion: 'fixture', daemonLogPath });
      await writeSessionMarker({ trackingKey: legacyPidSessionTrackingKey(12345), pid: 12345, happySessionId: 'selected-session', metadata: {
        sessionLogPath, flavor: 'codex', codexSessionId: vendorId,
        runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: { backendMode: 'appServer', providerSessionId: vendorId, homePath: providerHome } },
      } });
      const runtime = await createAdmittedPluginRuntimeFixture({ happyHomeDir: configuration.happyHomeDir,
        controller: pluginReloadController, runtimeOptions: { pluginIds: ['happier.agent.codex'] } });
      try {
        const admission = createFilesystemEffectAdmission({
          readAgentIsolation: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }),
          resolveHomeServerIdentityId: async () => 'home',
        });
        const admissions = vi.spyOn(admission, 'action');
        const manager = createRpcHandlerManager();
        registerMachineDiagnosticsRpcHandlers({ rpcHandlerManager: manager as unknown as RpcHandlerManager,
          filesystemEffectAdmission: admission });
        const result = await manager.handlers.get(RPC_METHODS.BUGREPORT_COLLECT_DIAGNOSTICS)!({
          sessionId: 'selected-session', logSelection: { daemon: true, session: true, provider: true },
        }, { signal: new AbortController().signal, callerAuthority: 'present_user',
          machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'machine',
            installationId: 'installation', role: 'manage', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true });
        expect(result).toMatchObject({ sessionDiagnostics: { logs: [
          { kind: 'daemon', status: 'collected', artifact: { content: 'DAEMON_BODY' } },
          { kind: 'session', status: 'collected', artifact: { content: 'SESSION_BODY' } },
          { kind: 'provider', status: 'collected', artifact: { content: 'PROVIDER_BODY' } },
        ] } });
        expect(admissions).toHaveBeenCalledTimes(1);
      } finally { await runtime.dispose(); }
    });
  });
  it('keeps only fixed technical fields when diagnostic producers add Account identity', () => {
    const ownerProfile = { email: 'owner@example.invalid' };
    const server = { activeServerId: 'home', serverUrl: 'https://home.invalid', publicServerUrl: 'https://home.invalid',
      webappUrl: 'https://app.invalid', ownerProfile };
    const snapshot = { daemonState: null, daemonLogs: [], stackContext: null, ownerProfile,
      runtime: { cwd: '', platform: 'linux', nodeVersion: 'v24', ownerProfile },
      doctorSnapshot: { capturedAt: '2026-11-05T00:00:00Z', server, accountId: null, ownerProfile,
        settings: { activeServerId: 'home', servers: [], knownAccountIds: [], ownerProfile } },
    };
    const projected = projectIdentityFreeMachineDiagnostics(snapshot);
    expect(JSON.stringify(projected)).not.toContain('ownerProfile');
    expect(projected).toMatchObject({ doctorSnapshot: { server: { serverUrl: 'https://home.invalid' } },
      runtime: { platform: 'linux', nodeVersion: 'v24' } });
    expect(snapshot.ownerProfile).toEqual(ownerProfile);
  });

  it('collects one admitted Doctor snapshot without reading Bug Report state, logs or Stack context', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'happier-doctor-projection-' }, async ({ homeDir }) => {
      await mkdir(configuration.logsDir, { recursive: true });
      const daemonLogPath = join(configuration.logsDir, 'fixture-daemon.log');
      const runtimePath = join(homeDir, 'stack.runtime.json');
      await writeFile(daemonLogPath, 'daemon log');
      await writeFile(runtimePath, '{}');
      writeDaemonState({ pid: process.pid, httpPort: 1, startedAt: 1, startedWithCliVersion: 'fixture', daemonLogPath });
      const stack = createEnvKeyScope(['HAPPIER_STACK_RUNTIME_STATE_PATH']);
      stack.patch({ HAPPIER_STACK_RUNTIME_STATE_PATH: runtimePath });
      const readFile = vi.spyOn(fsPromises, 'readFile');
      const readdir = vi.spyOn(fsPromises, 'readdir');
      const countReads = (path: string) => readFile.mock.calls.filter(([candidate]) => candidate === path).length;
      const countLogListings = () => readdir.mock.calls.filter(([candidate]) => candidate === configuration.logsDir).length;
      const manager = createRpcHandlerManager();
      registerMachineDiagnosticsRpcHandlers({
        rpcHandlerManager: manager as unknown as RpcHandlerManager,
        filesystemEffectAdmission: createFilesystemEffectAdmission({
          readAgentIsolation: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }),
          resolveHomeServerIdentityId: async () => 'home',
        }),
      });
      const controller = new AbortController();
      const context: RpcHandlerContext = { signal: controller.signal, callerAuthority: 'present_user',
        machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'machine',
          installationId: 'installation', role: 'manage', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true };
      const collect = async (input: object, rpcContext?: RpcHandlerContext) =>
        await manager.handlers.get(RPC_METHODS.BUGREPORT_COLLECT_DIAGNOSTICS)!(input, rpcContext);
      try {
        const full = BugReportMachineDiagnosticsSnapshotSchema.parse(await collect({}, context));
        expect(full).toMatchObject({ daemonLogs: [expect.objectContaining({ path: daemonLogPath })], stackContext: { runtimeState: '{}' } });
        const fullStateReads = countReads(configuration.daemonStateFile);
        expect(countLogListings()).toBe(1);
        expect(countReads(runtimePath)).toBe(1);
        readFile.mockClear();
        readdir.mockClear();

        const scoped = await collect({ scope: 'doctor' }, context);
        expect(countLogListings()).toBe(0);
        expect(countReads(runtimePath)).toBe(0);
        expect(countReads(configuration.daemonStateFile)).toBeLessThan(fullStateReads);
        expect(scoped).toEqual({ doctorSnapshot: { ...full.doctorSnapshot, capturedAt: expect.any(String) } });

        await expect(collect({ scope: 'doctor' })).resolves.toMatchObject({ ok: false, errorCode: 'filesystem_identity_custody_unavailable' });
        controller.abort();
        await expect(collect({ scope: 'doctor' }, context)).resolves.toMatchObject({ ok: false, errorCode: 'filesystem_identity_custody_unavailable' });
      } finally {
        readdir.mockRestore();
        readFile.mockRestore();
        stack.restore();
      }
    });
  });

  it('withholds the doctor Account inventory from Use while retaining technical diagnostics and Manage output', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'happier-use-doctor-identity-' }, async ({ homeDir }) => {
      await writeAccountChangesCursor('owner-account-fixture', 7);
      const stack = createEnvKeyScope(['HAPPIER_STACK_STACK', 'HAPPIER_STACK_ENV_FILE', 'HAPPIER_STACK_RUNTIME_STATE_PATH']);
      const runtimePath = join(homeDir, 'stack.runtime.json');
      const ownerIdentity = { accountId: 'owner-account-fixture', accountLabel: 'Owner fixture', email: 'owner@example.invalid' };
      await writeFile(runtimePath, JSON.stringify(ownerIdentity));
      stack.patch({ HAPPIER_STACK_STACK: 'fixture', HAPPIER_STACK_ENV_FILE: join(homeDir, 'stack.env'),
        HAPPIER_STACK_RUNTIME_STATE_PATH: runtimePath });
      try {
        const manager = createRpcHandlerManager();
        const params = { rpcHandlerManager: manager as unknown as RpcHandlerManager,
          filesystemEffectAdmission: createFilesystemEffectAdmission({
            readAgentIsolation: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }), resolveHomeServerIdentityId: async () => 'home',
          }) };
        registerMachineDiagnosticsRpcHandlers(params);
        const collect = manager.handlers.get(RPC_METHODS.BUGREPORT_COLLECT_DIAGNOSTICS)!;
        const context: RpcHandlerContext = { signal: new AbortController().signal, callerAuthority: 'present_user',
          machineAdmission: { actorAccountId: 'member', custodianAccountId: 'owner', machineId: 'machine',
            installationId: 'installation', role: 'use', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true };
        const use = await collect({}, context);
        expect(use).toMatchObject({ doctorSnapshot: { accountId: null, settings: { knownAccountIds: [] },
          server: { serverUrl: configuration.serverUrl } } });
        expect(JSON.stringify(use)).not.toContain('owner-account-fixture');
        expect(use).toMatchObject({ stackContext: null, daemonLogs: [] });
        expect(await collect({ scope: 'doctor' }, context)).toEqual({
          doctorSnapshot: { ...(use as { doctorSnapshot: object }).doctorSnapshot, capturedAt: expect.any(String) },
        });
        const manage = await collect({}, { ...context,
          machineAdmission: { ...context.machineAdmission!, role: 'manage' },
        });
        expect(manage).toMatchObject({ doctorSnapshot: { settings: { knownAccountIds: ['owner-account-fixture'] } } });
        expect(manage).toMatchObject({ stackContext: { runtimeState: JSON.stringify(ownerIdentity) } });
      } finally { stack.restore(); }
    });
  });

  it('gives a Use requester no facts about a Session selected through the custodian', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'happier-use-session-selector-' }, async () => {
      const { writeSessionMarker } = await import('@/daemon/sessionRegistry');
      await writeSessionMarker({ trackingKey: legacyPidSessionTrackingKey(12345), pid: 12345, happySessionId: 'custodian-session-full-id',
        metadata: { machineId: 'custodian-machine', flavor: 'codex' } });
      const manager = createRpcHandlerManager();
      registerMachineDiagnosticsRpcHandlers({ rpcHandlerManager: manager as unknown as RpcHandlerManager,
        filesystemEffectAdmission: createFilesystemEffectAdmission({
          readAgentIsolation: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }),
          resolveHomeServerIdentityId: async () => 'home',
        }) });
      const use = await manager.handlers.get(RPC_METHODS.BUGREPORT_COLLECT_DIAGNOSTICS)!({
        sessionId: 'custodian-session-full-id', logSelection: { daemon: false, session: true, provider: true },
      }, { signal: new AbortController().signal, callerAuthority: 'present_user',
        machineAdmission: { actorAccountId: 'member', custodianAccountId: 'owner', machineId: 'machine',
          installationId: 'installation', role: 'use', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true });
      // Session selection resolves with the custodian's credentials and markers,
      // which are never the Use requester's Session authority.
      expect(use).toMatchObject({ sessionDiagnostics: { context: { sessionId: '', metadataStatus: 'unavailable' } } });
      expect(JSON.stringify(use)).not.toContain('custodian-machine');
      expect(JSON.stringify(use)).not.toContain('codex');
    });
  });

  it('applies the selected-log policy through the real admitted diagnostics dispatcher', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'happier-selected-diagnostic-rpc-' }, async () => {
      const { writeSessionMarker } = await import('@/daemon/sessionRegistry');
      await mkdir(configuration.logsDir, { recursive: true });
      const path = join(configuration.logsDir, 'selected.log');
      const identityLog = 'SELECTED_RPC_LOG_BODY accountId=owner-account-fixture accountLabel=OwnerFixture email=owner@example.invalid';
      await writeFile(path, identityLog);
      writeDaemonState({ pid: process.pid, httpPort: 1, startedAt: 1, startedWithCliVersion: 'fixture', daemonLogPath: path });
      await writeSessionMarker({ trackingKey: legacyPidSessionTrackingKey(12345), pid: 12345, happySessionId: 'selected-session', metadata: { sessionLogPath: path } });
      const manager = createRpcHandlerManager();
      registerMachineDiagnosticsRpcHandlers({ rpcHandlerManager: manager as unknown as RpcHandlerManager,
        filesystemEffectAdmission: createFilesystemEffectAdmission({
          readAgentIsolation: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }),
          resolveHomeServerIdentityId: async () => 'home',
        }) });
      const collect = manager.handlers.get(RPC_METHODS.BUGREPORT_COLLECT_DIAGNOSTICS)!;
      const input = { sessionId: 'selected-session', logSelection: { daemon: false, session: true, provider: false } };
      const denied = await collect(input);
      expect(JSON.stringify(denied)).not.toContain('SELECTED_RPC_LOG_BODY');
      expect(denied).toMatchObject({ ok: false, errorCode: 'filesystem_identity_custody_unavailable' });
      const lifetime = new AbortController();
      const receivingAdmission: RpcHandlerContext = { signal: lifetime.signal, callerAuthority: 'account_automation',
        machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'machine',
          installationId: 'installation', role: 'manage', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true };
      const accepted = await collect(input, receivingAdmission);
      expect(JSON.stringify(accepted)).toContain(identityLog);
      const use = await collect(input, { ...receivingAdmission, machineAdmission: { ...receivingAdmission.machineAdmission!,
        actorAccountId: 'member', role: 'use' } });
      expect(JSON.stringify(use)).not.toContain('owner@example.invalid');
      expect(JSON.stringify(use)).not.toContain('SELECTED_RPC_LOG_BODY');
      expect(use).toMatchObject({ sessionDiagnostics: { context: { sessionId: '' }, logs: [
        { kind: 'daemon', status: 'disabled' }, { kind: 'session', status: 'disabled' }, { kind: 'provider', status: 'disabled' },
      ] } });
      for (const method of [RPC_METHODS.BUGREPORT_GET_LOG_TAIL, RPC_METHODS.DAEMON_SESSION_LOG_TAIL]) {
        const read = manager.handlers.get(method)!;
        expect(JSON.stringify(await read({ path }, receivingAdmission))).toContain(identityLog);
        const guest = await read({ path }, { ...receivingAdmission, machineAdmission: { ...receivingAdmission.machineAdmission!,
          actorAccountId: 'member', role: 'use' } });
        expect(JSON.stringify(guest)).not.toContain('owner@example.invalid');
        expect(guest).not.toHaveProperty('tail');
        expect(guest).toMatchObject({ error: expect.any(String) });
      }
      const technical = await collect({ sessionId: 'selected-session', logSelection: { daemon: false, session: false, provider: false } }, receivingAdmission);
      expect(JSON.stringify(technical)).not.toContain('SELECTED_RPC_LOG_BODY');
      expect(technical).toMatchObject({ doctorSnapshot: null, stackContext: null, sessionDiagnostics: { logs: [
        { kind: 'daemon', status: 'disabled' }, { kind: 'session', status: 'disabled' }, { kind: 'provider', status: 'disabled' },
      ] } });
      lifetime.abort();
      const retired = await collect(input, receivingAdmission);
      expect(JSON.stringify(retired)).not.toContain('SELECTED_RPC_LOG_BODY');
      expect(retired).toMatchObject({ ok: false, errorCode: 'filesystem_identity_custody_unavailable' });
    });
  });

  it('keeps a supplied executor behind admission and stops disclosure on local cancellation', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'happier-custom-diagnostic-custody-' }, async () => {
      const path = join(configuration.happyHomeDir, 'fixture.log');
      const marker = 'ordinary custom diagnostic fixture';
      await writeFile(path, marker);
      const manager = createRpcHandlerManager();
      const lifetime = new AbortController();
      let retireDuringRead = false;
      let reads = 0;
      const receivingAdmission: RpcHandlerContext = { signal: lifetime.signal, callerAuthority: 'account_automation',
        machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'machine',
          installationId: 'installation', role: 'manage', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true };
      registerMachineDiagnosticsRpcHandlers({ rpcHandlerManager: manager as unknown as RpcHandlerManager,
        filesystemEffectAdmission: createFilesystemEffectAdmission({ resolveHomeServerIdentityId: async () => 'home' }),
        actionExecutor: { execute: async () => {
          reads++;
          const tail = await readBugReportLogTail(path, 1024);
          if (retireDuringRead) lifetime.abort();
          return { ok: true, result: { ok: true, tail } };
        } },
      });
      const read = manager.handlers.get(RPC_METHODS.BUGREPORT_GET_LOG_TAIL)!;
      for (const context of [undefined,
        { ...receivingAdmission, machineAdmission: { ...receivingAdmission.machineAdmission!, actorAccountId: 'member', role: 'use' as const } },
      ]) {
        const result = await read({}, context);
        expect(JSON.stringify(result).includes(marker)).toBe(false);
        expect(result).toMatchObject({ ok: false, errorCode: 'filesystem_identity_custody_unavailable' });
      }
      expect(reads).toBe(0);
      const positive = await read({}, receivingAdmission);
      expect(JSON.stringify(positive).includes(marker)).toBe(true);
      expect(await read({}, { ...receivingAdmission, machineAdmission: { ...receivingAdmission.machineAdmission!, role: 'use' } }))
        .toMatchObject({ ok: false });
      retireDuringRead = true;
      await expect(read({}, receivingAdmission)).rejects.toMatchObject({ name: 'AbortError' });
    });
  });

  it('reads redacted bytes for admitted work and stops on local cancellation', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'happier-diagnostic-byte-currentness-' }, async () => {
      const path = join(configuration.happyHomeDir, 'fixture.log');
      await writeFile(path, 'ordinary byte-boundary fixture');
      const lifetime = new AbortController();
      const positive = await readBugReportLogTail(path, 1024, { signal: lifetime.signal });
      expect(positive).toBe('ordinary byte-boundary fixture');
      lifetime.abort();
      await expect(readBugReportLogTail(path, 1024, { signal: lifetime.signal })).rejects.toMatchObject({ name: 'AbortError' });
    });
  });

  it('keeps private Session and bug-report log bytes behind the common requester effect owner', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'happier-diagnostic-custody-' }, async () => {
      await mkdir(configuration.logsDir, { recursive: true });
      const path = join(configuration.logsDir, 'private-daemon.log');
      const marker = 'synthetic ordinary diagnostic fixture';
      await writeFile(path, marker, { mode: 0o600 });
      writeDaemonState({ pid: process.pid, httpPort: 1, startedAt: 1, startedWithCliVersion: 'fixture', daemonLogPath: path });
      const handlers = new Map<string, RpcHandler>();
      const manager = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain' });
      // The registration transport is the boundary; every diagnostics/path/log
      // reader and the canonical identity owner beneath it remains real.
      vi.spyOn(manager, 'registerHandler').mockImplementation((method, handler) => { handlers.set(method, handler); });
      const params: Parameters<typeof registerMachineDiagnosticsRpcHandlers>[0] & {
        filesystemEffectAdmission: ReturnType<typeof createFilesystemEffectAdmission>;
      } = { rpcHandlerManager: manager,
        filesystemEffectAdmission: createFilesystemEffectAdmission({ resolveHomeServerIdentityId: async () => 'home' }) };
      registerMachineDiagnosticsRpcHandlers(params);
      const receivingAdmission: RpcHandlerContext = { signal: new AbortController().signal, callerAuthority: 'present_user',
        machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'machine',
          installationId: 'installation', role: 'manage', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true };
      const denied: RpcHandlerContext[] = [
        { ...receivingAdmission, machineAdmission: { ...receivingAdmission.machineAdmission!, actorAccountId: 'member', role: 'use' } },
        { ...receivingAdmission, signal: AbortSignal.abort() },
      ];
      for (const [method, request] of [[RPC_METHODS.DAEMON_SESSION_LOG_TAIL, { path }],
        [RPC_METHODS.BUGREPORT_GET_LOG_TAIL, { path }], [RPC_METHODS.BUGREPORT_GET_LOG_TAIL, {}]] as const) {
        const read = handlers.get(method)!;
        for (const context of denied) {
          const result = await read(request, context);
          expect(result.success === false || result.ok === false).toBe(true);
          expect(JSON.stringify(result).includes(marker)).toBe(false);
          expect(result.errorCode).toBe('filesystem_identity_custody_unavailable');
        }
        for (const callerAuthority of ['present_user', 'account_automation'] as const) {
          const result = await read(request, { ...receivingAdmission, callerAuthority });
          expect(result.tail === marker).toBe(true);
        }
      }
      // A qualified owner still cannot use the Session-log deputy outside
      // its logs/stacks roots. Keep this distinct from custody refusal.
      const outsidePath = join(configuration.happyHomeDir, 'outside.log');
      await writeFile(outsidePath, marker, { mode: 0o600 });
      const outside = await handlers.get(RPC_METHODS.DAEMON_SESSION_LOG_TAIL)!({ path: outsidePath }, receivingAdmission);
      expect(outside).toMatchObject({ success: false });
      expect(outside).not.toHaveProperty('errorCode');
      expect(outside).not.toHaveProperty('tail');
      expect(JSON.stringify(outside).includes(marker)).toBe(false);
      vi.restoreAllMocks();
    });
  });

  it('dispatches bug-report diagnostics RPCs through ActionSpec when an executor is provided', async () => {
    const execute = vi.fn(async () => ({
      ok: true,
      result: { ok: true, diagnostic: 'redacted' },
    }));
    const mgr = createRpcHandlerManager();

    registerMachineDiagnosticsRpcHandlers({
      rpcHandlerManager: mgr as any,
      actionExecutor: { execute },
      filesystemEffectAdmission: createFilesystemEffectAdmission({ resolveHomeServerIdentityId: async () => 'home' }),
    } as any);

    const collect = mgr.handlers.get(RPC_METHODS.BUGREPORT_COLLECT_DIAGNOSTICS);
    if (!collect) {
      throw new Error('expected bug-report diagnostics handler');
    }

    await expect(collect({}, { signal: new AbortController().signal, callerAuthority: 'account_automation',
      machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'machine',
        installationId: 'installation', role: 'manage', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true }))
      .resolves.toEqual({ ok: true, diagnostic: 'redacted' });

    expect(execute).toHaveBeenCalledWith(
      'bugreport.collectDiagnostics',
      {},
      expect.objectContaining({ surface: 'rpc' }),
    );
  });
});
