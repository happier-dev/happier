import { Readable } from 'node:stream';
import { dirname, join } from 'node:path';
import * as fs from 'node:fs/promises';
import { expect, it, vi } from 'vitest';
import * as nativeProcess from '@happier-dev/cli-common/process';
import { getAgentCliRuntimeSpec } from '@happier-dev/agents';
import { resolveAgentCliManagedCommandPathForRuntime } from '@happier-dev/cli-common/agents/resolution';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import type { HostAgentIsolationLaunchContext } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { deriveAgentIsolationMemberIdentity } from '@/daemon/agentIsolation/provisioning';
import { ApiMachineClient } from '@/api/apiMachine';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { readAgentLaunchFrame } from '@/daemon/agentIsolation/agentLaunchFrame';
import { readScopedRunAsLaunch, runAgentIsolationMemberReadinessBoundary } from '@/daemon/agentIsolation/agentIsolationEffects.testkit';
import { isMemberAgentLaunchSpawn, spawnMemberEffectWorker } from '@/daemon/agentIsolation/memberEffectWorker.testkit';
import { buildMemberAgentInstallEnvironment } from '@/capabilities/installJobs/memberInstallEnvironment';
import { decodeRunnerDaemonPluginServiceWireValueV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonPluginServicesProtocol';
import { prepareRunnerDaemonPluginServices } from '@/agent/runtime/session/process/runnerDaemonPluginServices';
import { authorizeResolvedAgentNativeExecLaunchForHost } from '@/plugins/runtime/invocation/services/exec';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createAttachedManagedRunFixture } from './startDaemonSessionControlRuntime.accountManagedRun.testkit';

const memberProcess = vi.hoisted(() => ({ homeBacking: '' }));

vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: (...args: Parameters<typeof actual.spawn>) => {
    if (memberProcess.homeBacking && Array.isArray(args[1])) {
      const launch = readScopedRunAsLaunch(args[0], args[1]);
      if (isMemberAgentLaunchSpawn(launch.command, launch.args)) {
        return spawnMemberEffectWorker({ actualSpawn: actual.spawn, options: args[2], backing: memberProcess.homeBacking });
      }
    }
    return actual.spawn(...args);
  } };
});

it.skipIf(process.platform !== 'linux')('launches attached Pi, Codex and Side Question with the admitted guest member', async () => {
  const memberAccount = 'run-requester';
  let member: ReturnType<typeof deriveAgentIsolationMemberIdentity> & { agentUid: number; agentGid: number };
  const isolation: HostAgentIsolationLaunchContext = { managedHappierBinaryPath: '/fixture/happier',
    read: () => ({ enabled: true, memberProvisioning: 'linuxUsersV1',
      status: { kind: 'effective', platform: 'linux' }, workspaceRoots: member ? [member.workspaceRoot] : [] }),
    readMember: async ({ requesterIdentity }) => requesterIdentity.requester.accountId === memberAccount ? { identity: member,
      daemonObservation: { daemonIdentity: 'nonRoot', daemonUid: 1001, daemonUsername: 'daemon', daemonPrimaryGroup: 'daemon' } } : null,
  };
  const machine = new ApiMachineClient('custodian-token', { id: 'machine', encryptionMode: 'plain',
    dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, metadata: null, metadataVersion: 0,
    daemonState: null, daemonStateVersion: 0 }, undefined,
  { agentIsolation: isolation, resolveCurrentServerIdentityId: () => 'home' });
  const fixture = await createAttachedManagedRunFixture({ includeBundledDeclarations: true,
    browserStartup: { agentIsolation: isolation, getApiMachineForSessions: () => machine,
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'home', machineId: 'machine' }) } });
  const installation = await readOrCreateInstallationIdentity();
  const requester = { serverId: 'home', accountId: memberAccount, machineId: 'machine', installationId: installation.installationId };
  member = { ...deriveAgentIsolationMemberIdentity({ homeServerIdentityId: 'home', requester }), agentUid: 2401, agentGid: 2401 };
  const realpath = fs.realpath;
  const pathSpy = vi.spyOn(fs, 'realpath').mockImplementation(async path => String(path) === member.workspaceRoot ? member.workspaceRoot : await realpath(path));
  const native = nativeProcess.execFileWithDeadline;
  const processSpy = vi.spyOn(nativeProcess, 'execFileWithDeadline').mockImplementation(async (...request) =>
    await runAgentIsolationMemberReadinessBoundary({ request, nativeHome: { path: member.home, uid: member.agentUid } }) ?? await native(...request));
  fixture.tracked.runnerAgentSourceCustodyV1 = fixture.context.retainedAgent.sourceCustody;
  fixture.tracked.runnerProcessIdentity = fixture.context.runner;
  let requestId = 0;
  try {
    // The RunAs worker runs the real CLI resolver against the member's disposable home.
    memberProcess.homeBacking = join(fixture.directory, 'member-home');
    const processEnv = buildMemberAgentInstallEnvironment(memberProcess.homeBacking);
    for (const [runId, backendId] of [['pi-delegate', 'pi'], ['codex-delegate', 'codex'], ['side-question', 'codex']] as const) {
      const toolId = `${backendId}-cli`;
      const runtimeSpec = getAgentCliRuntimeSpec(backendId);
      if (!runtimeSpec) throw new Error(`Missing runtime for ${backendId}`);
      const executable = resolveAgentCliManagedCommandPathForRuntime(runtimeSpec, { processEnv });
      await fs.mkdir(dirname(executable), { recursive: true });
      await fs.writeFile(executable, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      const acquired = await fixture.dispatch({ kind: 'execution_run.snapshot.acquire_v1', backendTarget: { kind: 'backend', backendId },
        nativeRequester: { kind: 'isolated', requester, separationRequired: true } });
      expect(acquired, !acquired.ok ? JSON.stringify(acquired.error) : undefined)
        .toMatchObject({ ok: true, result: { kind: 'execution_run.snapshot' } });
      if (!acquired.ok || acquired.result.kind !== 'execution_run.snapshot') throw new Error('Missing admitted Run snapshot');
      const executionRunSnapshotId = acquired.result.snapshotId;
      const base = () => ({ requestId: `run-native-${++requestId}`, invocationId: runId });
      const dispatch = (operation: unknown) => fixture.dispatchRequest({ v: 1,
        context: { token: 'a'.repeat(43), sessionId: 'parent-session', executionRunSnapshotId }, operation });
      try {
        expect(await dispatch({ kind: 'plugin_services.prepare_v1', ...base(), executionRunCwd: fixture.fixture.happyHomeDir })).toMatchObject({ ok: true });
        const admission = await dispatch({ kind: 'plugin_exec.resolved_agent_launch.authorize_v1', ...base(),
          phase: 'admit', agentLaunchKind: 'exec' });
        expect(admission, !admission.ok ? JSON.stringify(admission.error) : undefined).toMatchObject({ ok: true });
        const resolved = await dispatch({ kind: 'plugin_exec.system_tools.resolve_v1', ...base(),
          request: { toolId, purpose: 'Open the Run native process' } });
        expect(resolved, !resolved.ok ? JSON.stringify(resolved.error) : undefined).toMatchObject({ ok: true });
        if (!resolved.ok || resolved.result.kind !== 'plugin_services.result_v1') throw new Error('Missing native fixture tool grant');
        const { resolutionId } = decodeRunnerDaemonPluginServiceWireValueV1(resolved.result.value) as { resolutionId: string };
        const launched = await dispatch({ kind: 'plugin_exec.launch.authorize_v1', ...base(), systemToolResolutionId: resolutionId,
          request: { executable: { kind: 'systemTool', id: toolId }, args: [], cwd: { root: 'workspace', relativePath: '' }, env: {} } });
        expect(launched, !launched.ok ? JSON.stringify(launched.error) : undefined).toMatchObject({ ok: true });
        if (!launched.ok || launched.result.kind !== 'plugin_services.result_v1') throw new Error('Missing admitted guest launch');
        const value = decodeRunnerDaemonPluginServiceWireValueV1(launched.result.value) as { launch: { stdinPreamble: string } };
        const frame = await readAgentLaunchFrame(Readable.from([Buffer.from(value.launch.stdinPreamble, 'base64')], { objectMode: false }), undefined, true);
        if ('action' in frame) throw new Error('Expected native launch frame');
        expect(frame.runtimeHome.startsWith(member.home + '/')).toBe(true);
        expect(frame.executable).toBe(executable);
      } finally {
        await dispatch({ kind: 'plugin_services.close_v1', ...base() });
        await fixture.dispatch({ kind: 'execution_run.snapshot.release_v1', snapshotId: executionRunSnapshotId });
      }
    }
  } finally {
    memberProcess.homeBacking = '';
    await fixture.cleanup();
    await machine.shutdown();
    processSpy.mockRestore(); pathSpy.mockRestore();
  }
}, 120_000);

it.skipIf(process.platform !== 'linux').each([
  { source: 'Account', collaborator: false },
  { source: 'Team', collaborator: false },
  { source: 'Account', collaborator: true },
] as const)('authorizes native Run Provider material ($source, collaborator=$collaborator)', async ({ source, collaborator }) => {
  let member: ReturnType<typeof deriveAgentIsolationMemberIdentity> & { agentUid: number; agentGid: number };
  const isolation: HostAgentIsolationLaunchContext = { managedHappierBinaryPath: '/fixture/happier',
    read: () => ({ enabled: true, memberProvisioning: 'linuxUsersV1',
      status: { kind: 'effective', platform: 'linux' }, workspaceRoots: member ? [member.workspaceRoot] : [] }),
    readMember: async () => ({ identity: member,
      daemonObservation: { daemonIdentity: 'nonRoot', daemonUid: 1001, daemonUsername: 'daemon', daemonPrimaryGroup: 'daemon' } }),
  };
  // No Project is associated with this Run. Keep the actual Machine's absent
  // finite-runtime result and its native admission/registration ports real.
  const machine = new ApiMachineClient('custodian-token', { id: 'machine', encryptionMode: 'plain',
    dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, metadata: null, metadataVersion: 0,
    daemonState: null, daemonStateVersion: 0 }, undefined,
    { agentIsolation: isolation, resolveCurrentServerIdentityId: () => 'home' });
  const fixture: Awaited<ReturnType<typeof createAttachedManagedRunFixture>> = await createAttachedManagedRunFixture({ issuedRequester: !collaborator, requesterAccountId: 'guest',
    requesterInstallationId: async () => (await readOrCreateInstallationIdentity()).installationId,
    materializationFiles: [{ relativePath: 'selected.json', utf8: JSON.stringify({ model: 'admitted-model' }) }],
    browserStartup: { agentIsolation: isolation, getApiMachineForSessions: () => machine,
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'home', machineId: 'machine' }),
      resolveServerFeaturesSnapshot: async () => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: { providers: { enabled: true } } }) }),
      async openTeamCredentialProviderBinding(input) {
        expect(input.providerSettingsOperationContext?.credentials.token).toBe(fixture.requester?.bootstrap.credentials.token);
        const rootPath = join(fixture.directory, 'team-config');
        await fs.mkdir(rootPath, { recursive: true });
        await fs.writeFile(join(rootPath, 'selected.json'), JSON.stringify({ model: 'admitted-model' }));
        return { providerBinding: {
          source: { kind: 'team_resource', resourceId: input.resourceId, resourceRevision: input.expectedResourceRevision },
          model: { id: input.modelId, name: 'Team model' },
          upstream: { protocol: 'openai-chat', normalizedUrl: 'https://provider.test/v1', credential: 'apiKey' },
          materialization: { v: 1, kind: 'configFile', rootPath, relativePaths: ['selected.json'] },
        }, environmentOverlay: [{ name: 'RUN_PROVIDER_TOKEN', value: 'team-host-token', source: 'provider' }], additionalRedactionValues: [], cleanup() {} };
      },
    },
  });
  const requester = collaborator ? { serverId: 'home', machineId: 'machine', accountId: 'guest',
    installationId: (await readOrCreateInstallationIdentity()).installationId } : fixture.requester?.bootstrap.attribution;
  if (!requester) throw new Error('Missing actual requester custody');
  member = { ...deriveAgentIsolationMemberIdentity({ homeServerIdentityId: 'home', requester }), agentUid: 2401, agentGid: 2401 };
  const realpath = fs.realpath;
  const pathSpy = vi.spyOn(fs, 'realpath').mockImplementation(async path => String(path) === member.workspaceRoot ? member.workspaceRoot : await realpath(path));
  const native = nativeProcess.execFileWithDeadline;
  const retiredHomes: string[] = [];
  const processSpy = vi.spyOn(nativeProcess, 'execFileWithDeadline').mockImplementation(async (...request) => {
    const observed = await runAgentIsolationMemberReadinessBoundary({ request, nativeHome: { path: member.home, uid: member.agentUid } });
    if (observed && request[2]?.inputBytes) {
      const frame = await readAgentLaunchFrame(Readable.from([request[2].inputBytes], { objectMode: false }), undefined, true);
      if ('action' in frame && frame.action === 'retire_operation') retiredHomes.push(frame.runtimeHome);
    }
    return observed ?? native(...request);
  });
  let snapshotId: string | undefined;
  const runId = fixture.proof.executionRunId;
  let requestId = 0;
  const dispatch = (operation: unknown) => fixture.dispatchRequest({ v: 1,
    context: { token: 'a'.repeat(43), sessionId: 'parent-session', executionRunSnapshotId: snapshotId }, operation });
  const base = () => ({ requestId: `native-provider-${++requestId}`, invocationId: runId });
  try {
    const acquired = await fixture.dispatch({ kind: 'execution_run.snapshot.acquire_v1', backendTarget: { kind: 'backend', backendId: fixture.fixture.agentId },
      ...(collaborator ? { nativeRequester: { kind: 'isolated', requester, separationRequired: true } } : {}) });
    if (!acquired.ok || acquired.result.kind !== 'execution_run.snapshot') throw new Error('Missing admitted Run snapshot');
    snapshotId = acquired.result.snapshotId;
    const prepared = await dispatch({ kind: 'execution_run.provider.prepare_v1', selection: { agentTargetKey: fixture.fixture.agentTargetKey,
      providerConnectionId: source === 'Team' ? null : 'run-gateway', modelId: 'example' },
      ...(source === 'Team' ? { teamCredentialModel: { kind: 'team_credential_provider_model', resourceId: 'team-resource', teamId: 'team',
        deliveryMode: 'direct', expectedResourceRevision: 1, agentTargetKey: fixture.fixture.agentTargetKey, modelId: 'example' } } : {}),
      backendTarget: { kind: 'backend', backendId: fixture.fixture.agentId },
      agentId: fixture.fixture.agentId, runId, controllerOccurrenceId: fixture.proof.executionRunOccurrenceId,
      expectedAccountSettingsScopeKey: fixture.proof.expectedAccountSettingsScopeKey });
    expect(prepared).toMatchObject({ ok: true, result: { kind: 'execution_run.provider.prepared', ok: true } });
    if (!prepared.ok || prepared.result.kind !== 'execution_run.provider.prepared' || !prepared.result.ok) throw new Error('Missing genuine Provider preparation');
    const binding = prepared.result.providerBinding;
    if (binding?.materialization.kind !== 'configFile') throw new Error('Missing admitted config');
    const config = join(binding.materialization.rootPath, 'selected.json');
    const hostEnvironment = Object.fromEntries(prepared.result.environmentOverlay.flatMap(entry => typeof entry.value === 'string' ? [[entry.name, entry.value]] : []));
    // This is the attested runner's original Agent binding, independent of the
    // Provider result; it is the real invocation admission expected by startup.
    fixture.tracked.runnerAgentSourceCustodyV1 = fixture.context.retainedAgent.sourceCustody;
    fixture.tracked.runnerProcessIdentity = fixture.context.runner;
    if (source === 'Team') {
      await expect(dispatch({ kind: 'plugin_services.prepare_v1', ...base(), invocationId: 'foreign-run',
        executionRunCwd: fixture.fixture.happyHomeDir })).resolves.toMatchObject({ ok: false, error: { code: 'credential_scope_denied' } });
    }
    expect(await dispatch({ kind: 'plugin_services.prepare_v1', ...base(), executionRunCwd: fixture.fixture.happyHomeDir })).toMatchObject({ ok: true });
    const executable = join(fixture.directory, 'native-fixture');
    await fs.writeFile(executable, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const resolved = await dispatch({ kind: 'plugin_exec.system_tools.resolve_v1', ...base(),
      request: { toolId: 'fixture-runtime', purpose: 'Run admitted Provider fixture', preferredPath: executable } });
    if (!resolved.ok || resolved.result.kind !== 'plugin_services.result_v1') throw new Error('Missing native fixture tool grant');
    const resolution = decodeRunnerDaemonPluginServiceWireValueV1(resolved.result.value) as { resolutionId: string };
    const launched = await dispatch({ kind: 'plugin_exec.launch.authorize_v1', ...base(), systemToolResolutionId: resolution.resolutionId,
      request: { executable: { kind: 'systemTool', id: 'fixture-runtime' }, args: [config], cwd: { root: 'workspace', relativePath: '' },
        env: { ...hostEnvironment, RUN_PROVIDER_TOKEN: 'synthetic-runner-decoy' }, requiredFiles: [config] } });
    if (collaborator) {
      expect(launched.ok, 'a different Account must never receive a native frame with the prepared Provider material').toBe(false);
      expect(launched).toMatchObject({ ok: false, error: { code: 'credential_scope_denied' } });
      expect(launched).not.toHaveProperty('result');
      return;
    }
    expect(launched, !launched.ok ? JSON.stringify(launched.error) : undefined).toMatchObject({ ok: true });
    if (!launched.ok || launched.result.kind !== 'plugin_services.result_v1') throw new Error('Missing selected native frame');
    const value = decodeRunnerDaemonPluginServiceWireValueV1(launched.result.value) as { launch: { stdinPreamble: string } };
    const frame = await readAgentLaunchFrame(Readable.from([Buffer.from(value.launch.stdinPreamble, 'base64')], { objectMode: false }), undefined, true);
    if ('action' in frame) throw new Error('Expected native launch frame');
    expect(frame.environment.RUN_PROVIDER_TOKEN === hostEnvironment.RUN_PROVIDER_TOKEN).toBe(true);
    expect(frame.environment.RUN_PROVIDER_TOKEN === 'synthetic-runner-decoy').toBe(false);
    expect(frame.environment.HAPPIER_SESSION_MCP_CONTEXT_FILE).toBeUndefined();
    expect(frame.args).toContain(join(frame.runtimeHome, 'files/required/0/selected.json'));
    const selected = frame.selectedMaterials.find(file => file.relativePath === 'files/required/0/selected.json');
    expect(JSON.parse(Buffer.from(selected!.contentBase64, 'base64').toString())).toEqual({ model: 'admitted-model' });
    expect(await dispatch({ kind: 'plugin_services.close_v1', ...base() })).toMatchObject({ ok: true });
    expect(retiredHomes).toEqual([frame.runtimeHome]);
  } finally {
    if (snapshotId) {
      await dispatch({ kind: 'plugin_services.close_v1', ...base() });
      await fixture.dispatch({ kind: 'execution_run.snapshot.release_v1', snapshotId });
    }
    await fixture.cleanup();
    await machine.shutdown();
    processSpy.mockRestore(); pathSpy.mockRestore();
  }
}, 120_000);

it.skipIf(process.platform === 'win32').each([
  { transport: 'process', person: 'the Session’s person', placed: true },
  { transport: 'process', person: 'another Account', placed: false },
  { transport: 'acp', person: 'the Session’s person', placed: true },
  { transport: 'acp', person: 'another Account', placed: false },
] as const)('launches a Run with the key its Session set only for the Session’s person ($transport, $person)', async ({ transport, placed }) => {
  const key = 'RUN_PROVIDER_TOKEN';
  const machine = new ApiMachineClient('custodian-token', { id: 'machine', encryptionMode: 'plain',
    dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, metadata: null, metadataVersion: 0,
    daemonState: null, daemonStateVersion: 0 }, undefined, { resolveCurrentServerIdentityId: () => 'home' });
  const fixture = await createAttachedManagedRunFixture({ issuedRequester: true,
    requesterInstallationId: async () => (await readOrCreateInstallationIdentity()).installationId,
    browserStartup: { getApiMachineForSessions: () => machine,
      agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'home', machineId: 'machine' }) } });
  // The connected Machine client answers which Project owns the folder; this one has none.
  vi.spyOn(machine, 'resolveProjectFiniteRuntime').mockResolvedValue({ serverId: 'home', machineId: 'machine', accountId: 'account',
    credentials: fixture.requester!.bootstrap.credentials, serverHttpBaseUrl: 'https://home.test', operationRuntime: {}, isCurrent: async () => true } as never);
  // The Session's own process holds the value, set for it or exported on the computer.
  vi.stubEnv(key, 'selected');
  fixture.tracked.runnerAgentSourceCustodyV1 = fixture.context.retainedAgent.sourceCustody;
  fixture.tracked.runnerProcessIdentity = fixture.context.runner;
  const lifetime = new AbortController();
  let snapshotId: string | undefined;
  try {
    const { installationId } = await readOrCreateInstallationIdentity();
    const acquired = await fixture.dispatch({ kind: 'execution_run.snapshot.acquire_v1', backendTarget: { kind: 'backend', backendId: fixture.fixture.agentId },
      nativeRequester: { kind: 'isolated', separationRequired: !placed,
        requester: { serverId: 'home', accountId: placed ? 'account' : 'run-requester', machineId: 'machine', installationId } } });
    if (!acquired.ok || acquired.result.kind !== 'execution_run.snapshot') throw new Error(`Missing admitted Run snapshot: ${JSON.stringify(acquired)}`);
    snapshotId = acquired.result.snapshotId;
    const cwd = fixture.fixture.happyHomeDir;
    const executable = join(fixture.directory, 'native-fixture');
    await fs.writeFile(executable, `#!/bin/sh\n[ "$${key}" = selected ] && printf selected\n`, { mode: 0o755 });
    const services = await prepareRunnerDaemonPluginServices({ invocationId: 'session-value-run', executionRunCwd: cwd,
      signal: lifetime.signal, local: createUnavailablePluginServices(), dispatch: async (operation, options) => {
        const response = await fixture.dispatchRequest({ v: 1, operation,
          context: { token: 'a'.repeat(43), sessionId: 'parent-session', executionRunSnapshotId: snapshotId } }, options?.signal);
        if (!response.ok) throw Object.assign(new Error(response.error.message), { code: response.error.code });
        if (response.result.kind !== 'plugin_services.result_v1') throw new Error('Missing invocation service result');
        return decodeRunnerDaemonPluginServiceWireValueV1(response.result.value);
      } });
    const env = { PATH: process.env.PATH ?? '', [key]: 'selected' };
    const launch = async () => {
      if (transport === 'acp') {
        const authorized = await authorizeResolvedAgentNativeExecLaunchForHost(services.exec, { command: executable, args: [], cwd, env },
          lifetime.signal, undefined, 'acp');
        try { return authorized.env[key]; } finally { await authorized.release(); }
      }
      const tool = await services.exec.systemTools.resolve({ toolId: 'fixture-runtime', purpose: 'Open the Run native process', preferredPath: executable });
      return new TextDecoder().decode((await services.exec.run({ executable: tool.executable, args: [], cwd, env })).stdout);
    };
    if (placed) await expect(launch()).resolves.toBe('selected');
    else await expect(launch()).rejects.toMatchObject({ code: 'credential_scope_denied' });
  } finally {
    lifetime.abort();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    if (snapshotId) await fixture.dispatch({ kind: 'execution_run.snapshot.release_v1', snapshotId });
    await fixture.cleanup();
    await machine.shutdown();
  }
}, 120_000);
