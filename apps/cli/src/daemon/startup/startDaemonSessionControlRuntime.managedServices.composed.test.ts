import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { afterEach, expect, it, onTestFailed, onTestFinished, vi } from 'vitest';
import { PLUGIN_MANIFEST as OPENCODE_MANIFEST } from '@happier-dev/plugins-opencode/manifest';
import { execFileWithDeadline } from '@happier-dev/cli-common/process';
import { resolveAgentCliManagedCommandPathForRuntime } from '@happier-dev/cli-common/agents/resolution';
import { projectNativeAgentCliRuntimeDescriptor } from '@/plugins/projection/registry/agentCliMetadata';
import { bindAgentCliLaunchSpec, buildAgentCliLaunchSpecFromResolution } from '@/packagedRuntime/managedTools/agentCliLaunchSpec';
import { configuration } from '@/configuration';
import { resolveSpawnChildEnvironment } from '@/daemon/spawn/resolveSpawnChildEnvironment';
import { writeExecutableShimSync } from '@/testkit/fs/executableShim';
import { createDaemonControlApp, type startDaemonControlServer } from '@/daemon/controlServer';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { refreshTrackedRunnerAgentRuntimeDaemonServiceAuthority } from '@/daemon/agentRuntime/refreshTrackedRunnerAgentRuntimeDaemonServiceAuthority';
import { createAgentRuntimeDaemonServiceAuthorityPath } from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import { hashProcessCommand } from '@/daemon/sessionRegistry';
import { resolveLocalPathPluginSource } from '@/plugins/discovery/sources/localPath';
import { bindPluginRuntimeSourceAuthority } from '@/plugins/runtime/sourceAuthority';
import { resolvePluginContributes } from '@/plugins/projection/registry/resolvePluginContributions';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { loadVerifiedPluginModule } from '@/plugins/runtime/loadPluginModule';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { createDaemonPluginSecretCustodyRouter } from '@/plugins/runtime/context/secrets';
import { readOrCreateDeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { AGENT_RUNTIME_DAEMON_SERVICES_PATH, AgentRuntimeDaemonServiceResponseV1Schema } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { projectManagedServiceSpawnEnvironmentKeys } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import { buildOpenCodeManagedServerSpawnSpec } from '../../../../../packages/plugins/opencode/src/agent/runtime/server/spawnSpec';
import { resolveOpenCodeSystemToolId, OPEN_CODE_SYSTEM_TOOL_ID, OPEN_CODE_V2_SYSTEM_TOOL_ID } from '../../../../../packages/plugins/opencode/src/agent/systemTool';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createPurposeTargetResolver } from '@happier-dev/cli-common/connectedAccounts';
import { PluginConnectedAccountAuthenticationV2Schema, QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol';
import { decodeRunnerDaemonPluginServiceWireValueV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonPluginServicesProtocol';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null }));
// Only the listening socket is replaced. Requests below use real HTTP injection,
// signed authority publication, registry attestation and the startup dispatcher.
vi.mock('@/daemon/controlServer', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/controlServer')>(),
  startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
    boundary.control = input;
    return { port: 43129, stop: async () => {} };
  },
}));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); boundary.control = null; });

it.skipIf(process.platform === 'win32').each([
  { preset: false, expected: 'daemon' },
  { preset: true, expected: 'preset' },
])('launches OpenCode V2 from the Codex carrier with the $expected program', async ({ preset, expected }) => {
  const cliRoot = await mkdtemp(join(tmpdir(), 'happier-opencode-child-cli-'));
  onTestFinished(() => rm(cliRoot, { recursive: true, force: true }));
  const executable = writeExecutableShimSync({ dir: cliRoot, fileName: 'opencode2', contents: '#!/bin/sh\nprintf "daemon %s\n" "$1"\n' });
  const selectedProgram = writeExecutableShimSync({ dir: cliRoot, fileName: 'preset-opencode2', contents: '#!/bin/sh\nprintf "preset %s\n" "$1"\n' });
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, 'codex', false,
    undefined, createPluginReloadController(), {
      additionalPluginIds: ['happier.agent.opencode'],
      processEnv: { HAPPIER_OPENCODE_PATH: executable, PATH: join(cliRoot, 'empty-path') },
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'srv_session_home', machineId: 'machine' }),
      agentIsolation: { managedHappierBinaryPath: process.execPath,
        read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
    });
  h.tracked.runnerAgentInvocationContext = { ...h.tracked.runnerAgentInvocationContext!,
    agentCliLaunch: { localAgentId: 'codex', spec: {
      source: 'override', resolvedPath: join(h.f.directory, 'codex'),
      command: join(h.f.directory, 'codex'), args: ['--carrier-only'],
    } },
  };
  const snapshot = await h.dispatch({ kind: 'execution_run.snapshot.acquire_v1',
    backendTarget: { kind: 'backend', backendId: 'opencode' } });
  if (!snapshot.ok || snapshot.result.kind !== 'execution_run.snapshot') throw new Error(`Missing OpenCode Run snapshot: ${JSON.stringify(snapshot)}`);
  const snapshotId = snapshot.result.snapshotId;
  const runId = 'opencode-on-codex-carrier';
  try {
    const prepare = { kind: 'plugin_services.prepare_v1' as const, ...h.operationBase(runId), executionRunCwd: h.cwd,
      ...(preset ? { presetAgentCliEnvironment: { HAPPIER_OPENCODE_PATH: selectedProgram } } : {}) };
    const prepared = await h.dispatch(prepare, snapshotId);
    expect(prepared).toMatchObject({ ok: true });
    const spec = buildOpenCodeManagedServerSpawnSpec({ id: 'opencode-server', dialect: 'v1', systemToolId: OPEN_CODE_SYSTEM_TOOL_ID });
    if (spec.mode.kind !== 'spawn') throw new Error('Expected managed server launch');
    const authorized = await h.dispatch({ kind: 'managed_server.supervision.authorize', requestId: 'opencode-child-launch',
      operationClaimId: runId, contributionId: 'happier.agent.opencode/agents/opencode', serverId: spec.id,
      executable: spec.mode.launch.executable,
      environmentKeys: [...projectManagedServiceSpawnEnvironmentKeys(spec), 'HAPPIER_TEST_PLUGIN_RUNNER_VALUE'],
    }, snapshotId);
    expect(authorized).toMatchObject({ ok: true });
    const v2 = buildOpenCodeManagedServerSpawnSpec({ id: spec.id, dialect: 'v2', systemToolId: OPEN_CODE_V2_SYSTEM_TOOL_ID });
    if (v2.mode.kind !== 'spawn') throw new Error('Expected managed server launch');
    const authorizedV2 = await h.dispatch({ kind: 'managed_server.supervision.authorize', requestId: 'v2-child-launch',
      operationClaimId: runId, contributionId: 'happier.agent.opencode/agents/opencode', serverId: v2.id,
      executable: v2.mode.launch.executable, environmentKeys: projectManagedServiceSpawnEnvironmentKeys(v2),
    }, snapshotId);
    if (!authorizedV2.ok || authorizedV2.result.kind !== 'managed_server.supervision'
      || authorizedV2.result.launch.kind !== 'daemonResolved') {
      throw new Error(`OpenCode V2 launch unavailable: ${JSON.stringify(authorizedV2)}`);
    }
    const { command, args } = authorizedV2.result.launch.value;
    await expect(execFileWithDeadline(command, [...(args ?? []), ...v2.mode.launch.args], { cwd: h.cwd, encoding: 'utf8' }))
      .resolves.toMatchObject({ stdout: `${expected} serve\n` });
  } finally {
    await h.dispatch({ kind: 'plugin_services.close_v1', ...h.operationBase(runId) }, snapshotId);
    await h.dispatch({ kind: 'execution_run.snapshot.release_v1', snapshotId });
  }
});

it.skipIf(process.platform === 'win32').each([
  { name: 'V2 from the Preset alone', generation: 'v2', daemon: false, preset: 'path', expected: 'preset' },
  { name: 'Auto from the Preset ahead of the installed stable program', generation: 'auto', daemon: true, preset: 'path', expected: 'preset' },
  { name: 'V2 from the Preset program override', generation: 'v2', daemon: true, preset: 'program', expected: 'preset' },
  { name: 'Stable from the Preset program override', generation: 'stable', daemon: true, preset: 'program', expected: 'preset' },
  { name: 'V2 without a Preset', generation: 'v2', daemon: true, preset: null, expected: 'daemon-v2' },
  { name: 'V2 with an unrelated Preset', generation: 'v2', daemon: true, preset: 'unrelated', expected: 'daemon-v2' },
] as const)('authorizes the OpenCode Session launch for $name', async ({ generation, daemon, preset, expected }) => {
  const home = await mkdtemp(join(tmpdir(), 'happier-opencode-preset-cli-'));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  const daemonBin = join(home, 'daemon');
  const presetBin = join(home, 'preset');
  await Promise.all([mkdir(daemonBin), mkdir(presetBin)]);
  const presetProgram = writeExecutableShimSync({ dir: presetBin,
    fileName: preset === 'program' ? 'chosen-opencode' : 'opencode',
    contents: '#!/bin/sh\nprintf "2.6.7\\n"\n' });
  if (daemon) {
    writeExecutableShimSync({ dir: daemonBin, fileName: 'opencode', contents: '#!/bin/sh\nprintf "1.19.0\\n"\n' });
    writeExecutableShimSync({ dir: daemonBin, fileName: 'opencode2', contents: '#!/bin/sh\nprintf "2.6.0\\n"\n' });
  }
  const processEnv = { PATH: daemonBin, HOME: home };
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, 'opencode', false,
    undefined, createPluginReloadController(), {
      processEnv, resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'srv_session_home', machineId: 'machine' }),
      agentIsolation: { managedHappierBinaryPath: process.execPath,
        read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
    });
  const profileEnvironmentVariables = preset === 'path' ? { PATH: [presetBin, daemonBin].join(delimiter) }
    : preset === 'program' ? { HAPPIER_OPENCODE_PATH: presetProgram }
    : preset === 'unrelated' ? { PATH: [join(home, 'other'), daemonBin].join(delimiter) }
    : {};
  const child = await resolveSpawnChildEnvironment({
    options: { directory: h.cwd, backendTarget: { kind: 'backend', backendId: 'opencode', sourceKind: 'built_in' } },
    happyHomeDir: h.f.directory, pluginRuntimeRegistry: h.plugin.registry, profileEnvironmentVariables, daemonSpawnHooks: null, processEnv,
    logDebug() {}, logInfo() {}, logWarn() {},
  });
  if (!child.ok || !child.agentCliLaunchSpec) throw new Error(`OpenCode admission failed: ${JSON.stringify(child)}`);
  h.tracked.runnerAgentInvocationContext = { ...h.tracked.runnerAgentInvocationContext!,
    agentCliLaunch: bindAgentCliLaunchSpec({ localAgentId: 'opencode', spec: child.agentCliLaunchSpec }) };
  const operationClaimId = 'opencode-preset-session';
  expect(await h.dispatch({ kind: 'plugin_services.prepare_v1', ...h.operationBase(operationClaimId) })).toMatchObject({ ok: true });
  const spec = buildOpenCodeManagedServerSpawnSpec({ id: 'opencode-server',
    dialect: generation === 'stable' ? 'v1' : 'v2', systemToolId: resolveOpenCodeSystemToolId(generation) });
  if (spec.mode.kind !== 'spawn') throw new Error('Expected managed server launch');
  const authorized = await h.dispatch({ kind: 'managed_server.supervision.authorize', requestId: operationClaimId,
    operationClaimId, contributionId: 'happier.agent.opencode/agents/opencode', serverId: spec.id,
    executable: spec.mode.launch.executable, environmentKeys: projectManagedServiceSpawnEnvironmentKeys(spec),
  });
  expect(authorized, JSON.stringify(authorized)).toMatchObject({ ok: true, result: { kind: 'managed_server.supervision', status: 'authorized',
    launch: { kind: 'daemonResolved', value: { command: expected === 'preset' ? presetProgram : join(daemonBin, 'opencode2') } } } });
});

it.skipIf(process.platform !== 'linux')('returns a typed refusal when managed OpenCode startup has no Session member material', async () => {
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, 'opencode', false,
    undefined, createPluginReloadController(), {
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'srv_session_home', machineId: 'machine' }),
      agentIsolation: { managedHappierBinaryPath: process.execPath,
        read: () => ({ enabled: true, memberProvisioning: 'linuxUsersV1',
          status: { kind: 'effective', platform: 'linux' }, workspaceRoots: [] }) },
    });
  const operationClaimId = 'opencode-without-session-material';
  expect(await h.dispatch({ kind: 'plugin_services.prepare_v1', ...h.operationBase(operationClaimId) })).toMatchObject({ ok: true });
  const spec = buildOpenCodeManagedServerSpawnSpec({ id: 'opencode-server', dialect: 'v2', systemToolId: OPEN_CODE_V2_SYSTEM_TOOL_ID });
  if (spec.mode.kind !== 'spawn') throw new Error('Expected managed server launch');
  await expect(h.dispatch({ kind: 'managed_server.supervision.authorize', requestId: operationClaimId,
    operationClaimId, contributionId: 'happier.agent.opencode/agents/opencode', serverId: spec.id,
    executable: spec.mode.launch.executable, environmentKeys: projectManagedServiceSpawnEnvironmentKeys(spec),
  })).resolves.toMatchObject({ ok: false, error: {
    code: 'agent_isolation_unavailable', retryable: false,
  } });
});

const accountAuthentication = PluginConnectedAccountAuthenticationV2Schema.parse({ defaultModeId: 'token', modes: [{
  id: 'token', kind: 'manual', outcomeReconciliation: 'none',
  fields: [{ id: 'token', title: 'Token', secret: true, schema: { type: 'string' } }],
}] });
const accountAgentPlugin: Parameters<typeof createInstalledProjectAgentDaemonFixture>[3] = {
  manifest: createPluginManifestV2Fixture({ id: 'acme.project-launch', contributes: {
    connectedAccountDescriptors: [{ id: 'subscription', title: 'Subscription', authentication: accountAuthentication }],
    agents: [{ id: 'agent', title: 'OpenCode account binding fixture', runtime: { kind: 'custom' }, primary: 'sessions',
      capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
      connectedAccounts: [{ purpose: 'openai-codex-model-request', service: 'subscription', materializationKinds: ['httpHeaders'] }] }],
  } }),
  files: {
    'agent.mjs': 'export function factory() { return { sessions: { open() { throw new Error("Binding observation cannot run inference"); } } }; }',
    'daemon.mjs': `import { factory } from './agent.mjs';
      export function activate(api) {
        const unused = async () => { throw new Error('Binding observation cannot invoke account credentials'); };
        api.connectedAccounts.register('subscription', {
          authentication: { modes: { token: { kind: 'manual', complete: unused } } },
          refresh: unused, revoke: unused, status: unused, materialize: unused,
        });
        api.agents.register('agent', factory, { sessionRunnerFactory: { module: './agent.mjs', export: 'factory', runtimeApiVersion: 1 } });
      }`,
  },
};
function createAccountOwner(accountIds: readonly string[], defaultAccountId?: string) {
  const service = { pluginId: 'acme.project-launch', localId: 'subscription' };
  const purpose = { consumer: { pluginId: service.pluginId, localId: 'agent' }, purpose: 'openai-codex-model-request' };
  // Account metadata transport is the boundary; binding and target resolution stay real.
  const resolver = createPurposeTargetResolver({ available: true,
    resolveService: async () => ({ service, authentication: accountAuthentication }),
    listAccounts: async () => accountIds.map(accountId => QualifiedConnectedAccountProfileV4Schema.parse({
      ref: { service, accountId }, authenticationModeId: 'token', status: 'connected', revisionSemantics: 'revisioned',
      credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationReady: true,
      configurationRevision: null, scopes: [], displayName: accountId,
    })),
  });
  const unused = async () => { throw new Error('Binding observation cannot select or materialize credentials'); };
  const binding = (accountId: string) => ({ purpose, target: { kind: 'account' as const, account: { service, accountId } } });
  const owner = createConnectedAccountPurposeBindingOwner({
    store: { read: async () => ({ v: 1 as const, bindings: defaultAccountId ? [binding(defaultAccountId)] : [] }), update: unused, subscribe: () => ({ dispose() {} }) },
    resolveTarget: resolver, selectTarget: unused, materializeAccount: unused,
    projectTargetAccounts: unused, assertTargetAccountMaterializable: unused,
  });
  return { owner, purpose, service, binding };
}

it('projects the detached OpenCode Run exact profile through its requester Account owner instead of the parent binding', async () => {
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, false, accountAgentPlugin, createPluginReloadController());
  const { owner, purpose, service, binding } = createAccountOwner(['parent-profile', 'judge-profile']);
  h.tracked.requesterSessionRuntimeContext = { ...h.requester, connectedAccountsOwner: owner };
  const parentLease = owner.activatePurposeBindings({ subject: { kind: 'session', sessionId: h.sessionId },
    purposes: [purpose], bindings: [binding('parent-profile')] });
  const runId = 'judge-with-exact-connected-profile';
  const runLease = owner.activatePurposeBindings({ subject: { kind: 'execution_run', runId,
    runnerPid: h.runner.pid, agentId: h.retainedAgent.agentId, isCurrent: () => true }, purposes: [purpose], bindings: [binding('judge-profile')] });
  onTestFinished(() => { runLease.dispose(); parentLease.dispose(); });
  h.connectedServiceRuntimeRegistry.registerRunTarget({ runKey: runId, pid: h.runner.pid,
    sessionId: h.sessionId, agentId: h.retainedAgent.agentId, exactPurposeBindingSubjectId: runLease.subjectId });
  const snapshot = await h.dispatch({ kind: 'execution_run.snapshot.acquire_v1',
    backendTarget: { kind: 'backend', backendId: h.retainedAgent.agentId } });
  if (!snapshot.ok || snapshot.result.kind !== 'execution_run.snapshot') throw new Error('Missing admitted Run snapshot');
  const snapshotId = snapshot.result.snapshotId;
  const prepared = await h.dispatch({ kind: 'plugin_services.prepare_v1', ...h.operationBase(runId), executionRunCwd: h.cwd }, snapshotId);
  expect(prepared).toMatchObject({ ok: true });
  const read = () => h.dispatch({ kind: 'plugin_connected_accounts.get_binding_v1', ...h.operationBase(runId), purpose: purpose.purpose }, snapshotId);
  const selected = await read();
  if (!selected.ok || selected.result.kind !== 'plugin_services.result_v1') throw new Error(`Missing connected binding: ${JSON.stringify(selected)}`);
  expect(decodeRunnerDaemonPluginServiceWireValueV1(selected.result.value)).toMatchObject({ account: { service, accountId: 'judge-profile' } });
  // An expired exact Run must not fall back to the still-active parent's profile.
  runLease.dispose();
  const retired = await read();
  if (!retired.ok || retired.result.kind !== 'plugin_services.result_v1') throw new Error('Missing retired binding result');
  expect(decodeRunnerDaemonPluginServiceWireValueV1(retired.result.value)).toBeNull();
  await h.dispatch({ kind: 'plugin_services.close_v1', ...h.operationBase(runId) }, snapshotId);
  await h.dispatch({ kind: 'execution_run.snapshot.release_v1', snapshotId });
});

it.each([
  ['development', 'metadata'], ['development', 'retained'],
  ['external', 'metadata'], ['external-development', 'metadata'],
] as const)('serves a refreshed %s Agent with an off-PATH %s CLI through signed authority and refuses its predecessor', async (source, launchSource) => {
  let phase = 'admitted_fixture';
  onTestFailed(() => console.error('Managed-service composition phase:', { source, launchSource, phase }));
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control,
    source === 'development' ? 'opencode' : undefined, false,
    source !== 'development' ? {
      manifest: { ...OPENCODE_MANIFEST, id: 'acme.project-launch', entrypoints: { daemon: './daemon.mjs' }, contributes: {
        systemTools: OPENCODE_MANIFEST.contributes.systemTools, agents: [{
          id: 'agent', title: 'External managed-service Agent', runtime: { kind: 'custom' }, primary: 'sessions',
          cli: { ...OPENCODE_MANIFEST.contributes.agents[0]!.cli!, auth: { support: 'unsupported', loginLaunches: [] } },
          catalog: { agentCliSystemTool: { toolId: 'opencode-cli' } },
          capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
        }],
        settings: OPENCODE_MANIFEST.contributes.settings.map(setting => ({ ...setting, target: { kind: 'agent', agent: 'agent' } })),
      } },
      files: {
        'agent.mjs': 'export function factory() { return { sessions: { open() { throw new Error("No inference at authorization"); } } }; }',
        'daemon.mjs': 'import { factory } from "./agent.mjs"; export function activate(api) { api.agents.register("agent", factory, { sessionRunnerFactory: { module: "./agent.mjs", export: "factory", runtimeApiVersion: 1 } }); }',
      },
    } : undefined, createPluginReloadController(), {
      // The person whose computer this is started the Session.
      ordinaryAccountSession: true, externalActionAccountId: 'requester',
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'srv_session_home', machineId: 'machine' }),
      agentIsolation: { managedHappierBinaryPath: process.execPath,
        read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
    });
  phase = 'fixture_ready';
  let retainedAgent = h.retainedAgent;
  if (source === 'external-development') {
    const loaded = await resolvePluginContributes({ happyHomeDir: h.f.directory, existingAgentIds: new Set() });
    if (!('committed' in h.plugin)) throw new Error('Missing authored external source');
    const generation = h.plugin.committed.generations.get(retainedAgent.pluginId);
    if (!generation) throw new Error('Missing physical external development source');
    const localSource = await resolveLocalPathPluginSource({ locator: generation.rootPath });
    if (!localSource.ok) throw new Error('Missing external source declaration');
    const sourceAuthority = bindPluginRuntimeSourceAuthority({
      custody: { kind: 'development', registeredRootId: localSource.pluginRootPath },
      resolvedRoot: localSource.pluginRootPath, observedRevision: 1,
    });
    if (sourceAuthority.kind !== 'development') throw new Error('Expected development source authority');
    const candidateScope = {};
    const entryPath = join(localSource.pluginRootPath, 'daemon.mjs');
    const module = await loadVerifiedPluginModule({ entryPath, loadMode: 'source-ts', generationScope: candidateScope });
    const registry = await resolveExecutablePluginRuntimeRegistry({ happyHomeDir: h.f.directory,
      pluginIds: [retainedAgent.pluginId],
      contributes: createResolvedContributionRegistry({ ...loaded, materializationIdsByPluginId: {} }),
      preparedDevelopmentActivationGraphsByPluginId: new Map([[retainedAgent.pluginId, {
        module, candidateScope, sourceAuthority, rootPath: localSource.pluginRootPath, entryPath,
      }]]),
    });
    // It holds the Account's connection until it is released.
    onTestFinished(() => registry.dispose());
    const binding = registry.agentRuntimesByAgentId.get(retainedAgent.agentId)?.sessionRunnerFactoryBinding;
    if (!binding || binding.sourceCustody.kind !== 'development') {
      throw new Error(`External development activation failed: ${JSON.stringify(registry.pluginDiagnosticsByPluginId[retainedAgent.pluginId])}`);
    }
    await h.plugin.controller.adoptPreparedRuntimeRegistry({ registry, changedPluginIds: [retainedAgent.pluginId], runningSessionDisposition: 'retainRunningSessions' });
    retainedAgent = binding;
  }
  const control = boundary.control;
  if (!control) throw new Error('Missing production control composition');
  const app = createDaemonControlApp(control);
  onTestFinished(() => app.close());
  const cli = OPENCODE_MANIFEST.contributes.agents[0]!.cli!;
  phase = 'cli_fixture';
  const executable = resolveAgentCliManagedCommandPathForRuntime(projectNativeAgentCliRuntimeDescriptor({
    agentId: retainedAgent.agentId, pluginId: retainedAgent.pluginId, title: 'Managed Agent', cli,
  }), { processEnv: { HAPPIER_HOME_DIR: h.f.directory } });
  await mkdir(dirname(executable), { recursive: true });
  await writeFile(executable, '');
  await chmod(executable, 0o700);
  vi.stubEnv('PATH', '');
  // Exclude real user installations from the fixture.
  vi.stubEnv('HOME', h.f.directory);
  vi.stubEnv('USERPROFILE', h.f.directory);
  const managedLaunch = buildAgentCliLaunchSpecFromResolution({ source: 'managed', command: executable },
    { processEnv: { HAPPIER_JS_RUNTIME_PATH: process.execPath } });
  if (!managedLaunch) throw new Error('Missing canonical managed CLI launch');
  const expectedArgs = [...managedLaunch.args, ...(launchSource === 'retained' ? ['--admitted-cli'] : [])];
  if (launchSource === 'retained') {
    h.tracked.runnerAgentInvocationContext = { ...h.tracked.runnerAgentInvocationContext!,
      agentCliLaunch: { localAgentId: retainedAgent.localAgentId,
        spec: { ...managedLaunch, args: expectedArgs } },
    };
  }

  const command = `${process.execPath} ${resolve('package-dist/index.mjs')} opencode`;
  h.tracked.processCommandHash = hashProcessCommand(command);
  h.tracked.agentRuntimeDaemonServiceAuthorityFilePath = await createAgentRuntimeDaemonServiceAuthorityPath({
    happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing,
  });
  const refresh = () => refreshTrackedRunnerAgentRuntimeDaemonServiceAuthority({
    happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing,
    httpPort: 43129, sessionId: h.sessionId, tracked: h.tracked,
    resolveCurrentRetainedAgent: () => retainedAgent,
    readProcessIdentityByPidFn: async pid => ({ pid, processStartTimeMs: h.tracked.processStartTimeMs!, command }),
    persistRunnerAgentCustody: async () => true,
  });
  phase = 'predecessor_authority';
  const predecessor = await refresh();
  // The OS boundary supplies a distinct successor process occurrence. Source
  // selection, signed authority refresh, tracked-row lookup and dispatch stay real.
  h.tracked.pid += 1;
  h.tracked.sessionRunnerPid = h.tracked.pid;
  h.tracked.processStartTimeMs = 2;
  h.tracked.runnerAgentBootstrapIdentity = { agentId: retainedAgent.agentId, backendId: retainedAgent.agentId };
  h.tracked.agentRuntimeDaemonServiceAuthorityFilePath = await createAgentRuntimeDaemonServiceAuthorityPath({
    happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing,
  });
  h.trackedSessionsByKey.set(h.tracked.trackingKey, h.tracked);
  phase = 'successor_authority';
  const successor = await refresh();
  expect(successor.document.runner.pid).not.toBe(predecessor.document.runner.pid);
  expect(successor.capabilityDigest).not.toBe(predecessor.capabilityDigest);
  const spec = buildOpenCodeManagedServerSpawnSpec({
    id: 'opencode-server', dialect: 'v1', systemToolId: OPEN_CODE_SYSTEM_TOOL_ID,
  });
  if (spec.mode.kind !== 'spawn') throw new Error('Expected the native managed-server spawn specification');
  const launch = spec.mode.launch;
  const invocationId = 'managed-server-invocation';
  const post = async (token: string, operation: object) => app.inject({
    method: 'POST', url: AGENT_RUNTIME_DAEMON_SERVICES_PATH,
    headers: { 'x-happier-daemon-token': token },
    payload: { v: 1, context: { sessionId: h.sessionId, token }, operation },
  });
  // The runner opens its plugin services first; a managed server starts inside that open invocation.
  const open = async (token: string) => {
    const opened = await post(token, { kind: 'plugin_services.prepare_v1', ...h.operationBase(invocationId) });
    expect(opened.statusCode, opened.body).toBe(200);
    expect(opened.json(), opened.body).toMatchObject({ ok: true });
  };
  const request = async (token: string) => post(token, {
      kind: 'managed_server.supervision.authorize', requestId: 'supervision-request', operationClaimId: invocationId,
      contributionId: `${retainedAgent.pluginId}/agents/${retainedAgent.localAgentId}`,
      serverId: spec.id,
      executable: launch.executable, environmentKeys: projectManagedServiceSpawnEnvironmentKeys(spec),
  });
  phase = 'stale_request';
  const stale = await request(predecessor.document.capability);
  expect(stale.statusCode, stale.body).toBe(403);
  phase = 'open_invocation';
  await open(successor.document.capability);
  phase = 'current_request';
  const current = await request(successor.document.capability);
  expect(current.statusCode, current.body).toBe(200);
  const response = AgentRuntimeDaemonServiceResponseV1Schema.parse(current.json());
  expect(response.ok, !response.ok ? response.error.code : undefined).toBe(true);
  expect(response).toMatchObject({
    ok: true, result: { kind: 'managed_server.supervision', status: 'authorized',
      launch: { kind: 'daemonResolved', value: { command: managedLaunch.command, args: expectedArgs } } },
  });
  for (const localAgentId of ['', 'different-agent']) {
    phase = 'misbound_launch';
    h.tracked.runnerAgentInvocationContext = { ...h.tracked.runnerAgentInvocationContext!,
      agentCliLaunch: { localAgentId,
        spec: managedLaunch },
    };
    const misbound = await request(successor.document.capability);
    expect(misbound.statusCode, misbound.body).toBe(500);
    expect(misbound.json()).toMatchObject({ code: 'plugin_agent_cli_system_tool_unavailable' });
  }
  const canonicalOrigin = 'http://127.0.0.1:4312';
  phase = 'secret_custody';
  const secretId = 'opencodeServerPassword';
  const custody = createDaemonPluginSecretCustodyRouter({
    paths: resolvePluginStorePaths({ happyHomeDir: configuration.happyHomeDir }),
    resolveDeviceLocalSecretStorage: async () => await readOrCreateDeviceLocalSecretStorage({
      path: join(configuration.happyHomeDir, 'device-local-secret-key.json'),
    }),
  }).resolve({ pluginId: retainedAgent.pluginId, declaration: {
    id: secretId, custody: 'daemon', managedServiceOrigin: { endpointSettingId: 'opencodeServerBaseUrl' },
  } });
  if (!custody) throw new Error('Missing daemon secret custody');
  await custody.set({ secretId, canonicalOrigin, value: 'fixture-managed-service-secret' });
  phase = 'secret_read';
  const secret = await app.inject({ method: 'POST', url: AGENT_RUNTIME_DAEMON_SERVICES_PATH,
    headers: { 'x-happier-daemon-token': successor.document.capability },
    payload: { v: 1, context: { sessionId: h.sessionId, token: successor.document.capability },
      operation: { kind: 'managed_server.secret.read', requestId: 'declared-secret-request', phase: 'read', secretId, canonicalOrigin } },
  });
  expect(secret.statusCode).toBe(200);
  expect(AgentRuntimeDaemonServiceResponseV1Schema.parse(secret.json())).toMatchObject({
    ok: true, result: { kind: 'managed_server.secret', status: 'resolved', value: 'fixture-managed-service-secret' },
  });
  if (source === 'external-development') {
    phase = 'foreign_binding';
    // Deliberately mis-bind the refresh producer. Even a signed, current runner
    // capability cannot substitute a foreign root for the registry occurrence.
    const foreignRoot = join(h.f.directory, 'foreign-agent-root');
    await mkdir(foreignRoot);
    retainedAgent = { ...retainedAgent, sourceCustody: { kind: 'development', registeredRootId: foreignRoot } };
    h.tracked.runnerAgentBootstrapIdentity = { agentId: retainedAgent.agentId, backendId: retainedAgent.agentId };
    h.tracked.agentRuntimeDaemonServiceAuthorityFilePath = await createAgentRuntimeDaemonServiceAuthorityPath({
      happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing,
    });
    const foreign = await refresh();
    const refused = await request(foreign.document.capability);
    // It neither inherits the open invocation nor opens one of its own.
    expect(refused.json(), refused.body).toMatchObject({ ok: false, error: { code: 'plugin_services_invocation_unavailable' } });
    const reopened = await post(foreign.document.capability, { kind: 'plugin_services.prepare_v1', ...h.operationBase('foreign-invocation') });
    expect(reopened.json(), reopened.body).toMatchObject({ ok: false, error: { code: 'plugin_services_retained_managed_dependency_unavailable' } });
  }
  phase = 'complete';
});

it.each([
  { starter: "the owner's Session", expected: 'owner-password' },
  { starter: "the owner's Run", run: 'custodian', expected: 'owner-password' },
  { starter: "a guest's Session", session: 'guest', expected: null },
  { starter: "a guest's Run in the owner's Session", run: 'guest', expected: null },
] as const)('gives $starter the saved OpenCode server password only when its person saved it', async ({ expected, ...person }) => {
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, 'opencode', false, undefined,
    createPluginReloadController(), { ordinaryAccountSession: true });
  const secretId = 'opencodeServerPassword';
  const canonicalOrigin = 'http://127.0.0.1:4312';
  const custody = createDaemonPluginSecretCustodyRouter({
    paths: resolvePluginStorePaths({ happyHomeDir: configuration.happyHomeDir }),
    resolveDeviceLocalSecretStorage: async () => await readOrCreateDeviceLocalSecretStorage({
      path: join(configuration.happyHomeDir, 'device-local-secret-key.json'),
    }),
  }).resolve({ pluginId: h.retainedAgent.pluginId, declaration: {
    id: secretId, custody: 'daemon', managedServiceOrigin: { endpointSettingId: 'opencodeServerBaseUrl' },
  } });
  if (!custody) throw new Error('Missing daemon secret custody');
  await custody.set({ secretId, canonicalOrigin, value: 'owner-password' });
  const attribution = (accountId: string) => ({ ...h.requester.bootstrap.attribution, accountId });
  if ('session' in person) h.tracked.requesterWorkAttributionV1 = attribution(person.session);
  let snapshotId: string | undefined;
  if ('run' in person) {
    const snapshot = await h.dispatch({ kind: 'execution_run.snapshot.acquire_v1',
      backendTarget: { kind: 'backend', backendId: h.retainedAgent.agentId },
      nativeRequester: { kind: 'isolated', separationRequired: person.run === 'guest', requester: attribution(person.run) } });
    if (!snapshot.ok || snapshot.result.kind !== 'execution_run.snapshot') throw new Error('Missing admitted Run snapshot');
    snapshotId = snapshot.result.snapshotId;
  }
  const read = async (phase: 'read' | 'revalidate', expectedRevision?: string) => await h.dispatch({ kind: 'managed_server.secret.read',
    requestId: `password-${phase}`, phase, secretId, canonicalOrigin, ...(expectedRevision ? { expectedRevision } : {}) }, snapshotId);
  const first = await read('read');
  expect(first).toMatchObject({ ok: true, result: { kind: 'managed_server.secret', status: 'resolved', value: expected } });
  if (!first.ok || first.result.kind !== 'managed_server.secret' || first.result.status !== 'resolved') throw new Error('Missing secret answer');
  expect(await read('revalidate', first.result.revision)).toMatchObject({ ok: true, result: { status: 'current' } });
  if (snapshotId) await h.dispatch({ kind: 'execution_run.snapshot.release_v1', snapshotId });
});

it.each([
  { starter: 'a guest', accountId: 'guest', expected: null },
  { starter: 'the owner', accountId: 'custodian', expected: 'owner-default' },
  { starter: "the owner's Agent", accountId: null, expected: 'owner-default' },
] as const)("gives a Run of $starter in the owner's Session only that person's account", async ({ accountId, expected }) => {
  const { owner, purpose } = createAccountOwner(['owner-default'], 'owner-default');
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, false, accountAgentPlugin, createPluginReloadController(),
    { ordinaryAccountSession: true, pluginRuntimeOptions: { connectedAccounts: owner } });
  const snapshot = await h.dispatch({ kind: 'execution_run.snapshot.acquire_v1',
    backendTarget: { kind: 'backend', backendId: h.retainedAgent.agentId },
    ...(accountId ? { nativeRequester: { kind: 'isolated', separationRequired: accountId === 'guest',
      requester: { ...h.requester.bootstrap.attribution, accountId } } } : {}) });
  if (!snapshot.ok || snapshot.result.kind !== 'execution_run.snapshot') throw new Error('Missing admitted Run snapshot');
  const { snapshotId } = snapshot.result;
  const run = () => h.operationBase('run-without-account');
  try {
    expect(await h.dispatch({ kind: 'plugin_services.prepare_v1', ...run(), executionRunCwd: h.cwd }, snapshotId)).toMatchObject({ ok: true });
    const selected = await h.dispatch({ kind: 'plugin_connected_accounts.get_binding_v1', ...run(), purpose: purpose.purpose }, snapshotId);
    if (!selected.ok || selected.result.kind !== 'plugin_services.result_v1') throw new Error(`Missing connected binding: ${JSON.stringify(selected)}`);
    const binding = decodeRunnerDaemonPluginServiceWireValueV1(selected.result.value);
    if (expected) expect(binding).toMatchObject({ account: { accountId: expected } });
    else expect(binding).toBeNull();
  } finally {
    await h.dispatch({ kind: 'plugin_services.close_v1', ...run() }, snapshotId);
    await h.dispatch({ kind: 'execution_run.snapshot.release_v1', snapshotId });
  }
});
