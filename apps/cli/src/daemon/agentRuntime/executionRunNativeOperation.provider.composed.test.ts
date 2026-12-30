import { Readable } from 'node:stream';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol';
import * as nativeProcess from '@happier-dev/cli-common/process';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { readLeasedAgentProviderBindingAdapter, readLeasedAgentProviderNativeHome } from '@/plugins/runtime/providerBindings/adapter';
import { composeProviderBindingMaterialization } from '@/providers/spawn/compose';
import { deriveAgentIsolationMemberIdentity } from '@/daemon/agentIsolation/provisioning';
import { prepareRequesterNativeOperation } from '@/daemon/agentIsolation/prepareNativeOperation';
import { readAgentLaunchFrame } from '@/daemon/agentIsolation/agentLaunchFrame';
import { resolveConnectedServiceMaterializedRootDir } from '@/daemon/connectedServices/materialize/resolveConnectedServiceMaterializedRootDir';
import { runAgentIsolationMemberReadinessBoundary } from '@/daemon/agentIsolation/agentIsolationEffects.testkit';
import { authorizeResolvedProjectExecLaunchForHost } from '@/plugins/runtime/invocation/services/exec';
import { createExecutionRunNativeOperationOwner } from './executionRunNativeOperation';
import { prepareExecutionRunProviderLaunch } from '@/agent/runtime/bridges/executionRun/runtime/providerLaunch';
import { withTempDir } from '@/testkit/fs/tempDir';
import { OPENCODE_PROVIDER_BINDING_ADAPTER_V1, OPENCODE_PROVIDER_OWNED_ENV_KEYS } from '../../../../../packages/plugins/opencode/src/agent/providerBinding/adapter';
import { createOpenCodeServerRuntimeAssembly } from '../../../../../packages/plugins/opencode/src/agent/runtime/server/assembly';
import { createContextFixture } from '../../../../../packages/plugins/opencode/src/agent/runtime/server/assembly.managedServices.testkit';

it.skipIf(process.platform !== 'linux').each([
  { agentId: 'fx', scope: 'session_owned' },
  { agentId: 'kimi', scope: 'session_owned' },
  { agentId: 'fx', scope: 'detached' },
])('keeps the admitted $agentId $scope Run config through preflight and ACP', async ({ agentId, scope }) => {
  const fixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: [`happier.agent.${agentId}`] } });
  const lifetime = new AbortController();
  const requester = { kind: 'isolated' as const, separationRequired: true,
    requester: { serverId: 'requester-home', accountId: 'requester', machineId: 'machine', installationId: 'installation' },
    homeServerIdentityId: 'requester-home' };
  const member = { ...deriveAgentIsolationMemberIdentity(requester), agentUid: 2401, agentGid: 2401 };
  const native = nativeProcess.execFileWithDeadline;
  const retiredHomes: string[] = [];
  const spy = vi.spyOn(nativeProcess, 'execFileWithDeadline').mockImplementation(async (...request) => {
    const observed = await runAgentIsolationMemberReadinessBoundary({ request, nativeHome: { path: member.home, uid: member.agentUid } });
    if (observed && request[2]?.inputBytes) {
      const frame = await readAgentLaunchFrame(Readable.from([request[2].inputBytes], { objectMode: false }), undefined, true);
      if ('action' in frame && frame.action === 'retire_operation') retiredHomes.push(frame.runtimeHome);
    }
    return observed ?? native(...request);
  });
  const machine = { managedHappierBinaryPath: '/fixture/happier',
    read: () => ({ enabled: true, memberProvisioning: 'linuxUsersV1' as const,
      status: { kind: 'effective' as const, platform: 'linux' as const }, workspaceRoots: [fixture.happyHomeDir] }),
    readMember: async () => ({ identity: member,
      daemonObservation: { daemonIdentity: 'nonRoot' as const, daemonUid: 1001, daemonUsername: 'daemon', daemonPrimaryGroup: 'daemon' } }),
  };
  let owner: ReturnType<typeof createExecutionRunNativeOperationOwner> | undefined;
  let provider: Awaited<ReturnType<typeof composeProviderBindingMaterialization>> | undefined;
  try {
    await fixture.registry.activateContributionsOnDemand([{ pluginId: `happier.agent.${agentId}`, localId: agentId, family: 'agents' }]);
    const lease = fixture.lease;
    const adapter = readLeasedAgentProviderBindingAdapter({ lease, agentId });
    const nativeHome = readLeasedAgentProviderNativeHome({ lease, agentId });
    if (!adapter || !nativeHome) throw new Error('Missing admitted Agent Provider contribution');
    const transport = { id: 'fixture-runtime', protocols: ['openai-chat'], uses: ['runtime'],
      destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } } as const;
    const model = { id: 'run-selected', name: 'Run selected', contextWindowTokens: 200000 };
    const materialization = await adapter.adapter.materialize({ v: 1, prepared: { v: 1, materialization: 'configFile' },
      binding: { v: 1, agentTargetKey: `agent:happier.agent.${agentId}/${agentId}`, contributionKey: null,
        selection: { connectionId: 'run-provider', model }, endpoint: { endpointTemplateId: 'custom', normalizedUrl: 'https://requester.test/v1',
          protocol: 'openai-chat', publicHeaders: {} }, runtimeCredentialTransport: transport, compatibilityFingerprint: 'pcf1:fixture' },
      credential: { kind: 'apiKey', transport, value: 'synthetic-requester-selection' } });
    provider = await composeProviderBindingMaterialization({ materializationBaseDir: join(fixture.happyHomeDir, 'provider'), materialization,
      nativeHome: { descriptor: nativeHome.descriptor,
        sourceEnvironment: { HOME: join(fixture.happyHomeDir, 'empty-home') }, homeDir: join(fixture.happyHomeDir, 'empty-home') } });
    const environment = Object.fromEntries(provider.providerEnvironmentOverlay.flatMap(entry => typeof entry.value === 'string' ? [[entry.name, entry.value]] : []));
    const selection = { environment, memberNativeConfig: provider.memberNativeConfig };
    owner = createExecutionRunNativeOperationOwner({ ingress: { signal: lifetime.signal }, agentIsolation: machine,
      resolveRequesterIdentity: async () => requester,
      ...(scope === 'session_owned' ? {
        providerEnvironmentKeys: adapter.support.authIsolation.ownedEnvKeys,
        providerLaunch: { agentId, descriptor: nativeHome.descriptor, read: async () => ({
          providerAccountId: requester.requester.accountId, ...selection }) },
      } : {}),
      machine: { readMemberFolderOwner: async () => null,
        prepareNativeOperation: input => prepareRequesterNativeOperation(input, { machine, homeServerIdentityId: requester.homeServerIdentityId,
          machineId: 'machine', installationId: 'installation' }) },
    });
    const operation = await owner.prepareNativeOperation(fixture.happyHomeDir, lifetime.signal, 'attached-run');
    if (!operation) throw new Error('Missing admitted Run native operation');
    const expectedRoot = scope === 'session_owned'
      ? resolveConnectedServiceMaterializedRootDir({ baseDir: member.home, agentId, materializationKey: 'attached-run' })
      : operation.materialTarget.runtimeHome;
    if (scope === 'detached') {
      expect(operation.agentIsolation.read()?.launch?.selectedMaterials).toEqual([]);
      operation.selectMemberLaunchMaterial?.({ provider: {
        ...selection, descriptor: nativeHome.descriptor, environmentKeys: adapter.support.authIsolation.ownedEnvKeys,
      } });
    }
    for (const args of [['status'], ['--acp']]) {
      const launch = await authorizeResolvedProjectExecLaunchForHost({ agentIsolation: operation.agentIsolation,
        launch: { command: '/installed/agent', args, cwd: fixture.happyHomeDir, env: {} },
        signal: operation.signal, assertCurrent() {} });
      const frame = await readAgentLaunchFrame(Readable.from([launch.stdinPreamble!], { objectMode: false }), undefined, true);
      if ('action' in frame) throw new Error('Expected native Agent payload');
      expect(frame.runtimeHome).toBe(expectedRoot);
      expect(frame.environment[agentId === 'fx' ? 'FX_HOME' : 'KIMI_CODE_HOME']).toBe(join(expectedRoot, 'native-home', ...(agentId === 'fx' ? ['.fx'] : [])));
      expect(frame.selectedMaterials.map(file => file.relativePath)).toContain(agentId === 'fx' ? 'native-home/.fx/settings.json' : 'native-home/config.toml');
      const config = frame.selectedMaterials.find(file => file.relativePath.endsWith(agentId === 'fx' ? 'settings.json' : 'config.toml'))!;
      expect(Buffer.from(config.contentBase64, 'base64').toString()).toContain('run-selected');
      expect(frame.environment.HAPPIER_SESSION_MCP_CONTEXT_FILE).toBeUndefined();
      launch.release?.();
    }
    await owner.disposeNativeOperation();
    if (scope === 'session_owned') expect(retiredHomes).not.toContain(expectedRoot);
    else expect(retiredHomes).toContain(expectedRoot);
    expect(retiredHomes).toHaveLength(1);
  } finally {
    await owner?.disposeNativeOperation();
    await provider?.cleanup?.();
    spy.mockRestore();
    await fixture.dispose();
  }
}, 120_000);

describe('Team OpenCode child Run Provider admission', () => {
  it.each([
    { scenario: 'reaches placement with the requester-selected binding', undeclared: false, providerAccountId: 'requester' },
    { scenario: 'refuses an unprepared Provider input before placement', undeclared: true, providerAccountId: 'requester' },
    { scenario: 'refuses the installed Account’s Provider preparation for a different requester', undeclared: false, providerAccountId: 'installer' },
  ])('$scenario', async ({ undeclared, providerAccountId }) => {
    await withTempDir('team-opencode-child-', async cwd => {
      const ctx = createContextFixture({ managedServerBaseUrl: 'http://127.0.0.1:49199' });
      const signal = ctx.abort.signal;
      const runId = 'team-child';
      const agentTargetKey = 'backend:opencode:built_in';
      const connectionId = ProviderConnectionIdSchema.parse('pc_team_child');
      const model = { id: 'vendor/model', name: 'Team model' };
      const normalizedUrl = 'http://127.0.0.1:39141/v1';
      const adapter = OPENCODE_PROVIDER_BINDING_ADAPTER_V1;
      const prepared = adapter.prepare({ v: 1, agentTargetKey, connectionId });
      if (!prepared.adapterBindingKey) throw new Error('Expected the prepared OpenCode binding key');
      const adapterBindingKey = prepared.adapterBindingKey;
      const materialization = await adapter.materialize({
        v: 1, prepared,
        binding: { v: 1, agentTargetKey, selection: { connectionId, model }, contributionKey: null,
          endpoint: { endpointTemplateId: 'openrouter-openai-chat', normalizedUrl, protocol: 'openai-chat', publicHeaders: {} },
          runtimeCredentialTransport: null, compatibilityFingerprint: 'pcf1:opencode-fixture' },
        credential: { kind: 'none' },
      });
      const composed = await composeProviderBindingMaterialization({ materialization, materializationBaseDir: cwd });
      const launch = await prepareExecutionRunProviderLaunch({
        backendTarget: { kind: 'builtInAgent', agentId: 'opencode' },
        agentId: 'opencode', runId, happyHomeDir: cwd, featureEnabled: true,
        prepareTeamCredentialProviderBinding: async () => ({
          providerBinding: { source: { kind: 'team_resource', resourceId: 'team-model', resourceRevision: 1 },
            model, upstream: { protocol: 'openai-chat', normalizedUrl, credential: 'none' },
            materialization: composed.launchMaterialization },
          environmentOverlay: composed.providerEnvironmentOverlay, additionalRedactionValues: [],
          cleanup: () => composed.cleanup?.(),
        }),
      });
      const requester = { kind: 'isolated' as const, separationRequired: false, accountAutomation: true,
        requester: { serverId: 'home', accountId: 'requester', machineId: 'machine', installationId: 'installation' } };
      let placementReached = false;
      const owner = createExecutionRunNativeOperationOwner({
        ingress: { signal },
        agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
        resolveRequesterIdentity: async () => { placementReached = true; return requester; },
        providerEnvironmentKeys: OPENCODE_PROVIDER_OWNED_ENV_KEYS,
        providerLaunch: { agentId: 'opencode', read: async () => ({ ...launch, providerAccountId }) },
        machine: {
          readMemberFolderOwner: async () => { throw new Error('Unexpected member folder lookup'); },
          prepareNativeOperation: async () => { throw new Error('Unexpected OS preparation'); },
        },
      });
      const placed = new Error('Stop before starting the native OpenCode process');
      vi.mocked(ctx.managedServices.supervise).mockImplementationOnce(async spec => {
        if (spec.mode.kind !== 'spawn') throw new Error('Expected owned OpenCode server');
        const env = spec.mode.launch.env;
        expect(JSON.parse(env?.OPENCODE_CONFIG_CONTENT ?? '{}')).toMatchObject({
          model: `${adapterBindingKey}/${model.id}`,
          provider: { [adapterBindingKey]: { options: { baseURL: normalizedUrl } } },
        });
        const operation = await owner.prepareNativeOperation(cwd, signal, runId, undeclared
          ? { ...spec.mode.launch, env: { ...env, OPENCODE_AUTH_CONTENT: 'unprepared-auth' } } : spec.mode.launch);
        expect(operation?.workingDirectory).toBe(cwd);
        throw placed;
      });
      try {
        const assembled = createOpenCodeServerRuntimeAssembly({ ctx, directory: cwd, executionRunId: runId,
          endpoint: { mode: 'managed-spawn' }, env: launch.environment,
          request: { kind: 'create', runId, cwd, profile: { pluginId: 'happier.agent.opencode', localId: 'opencode' },
            input: { text: 'Child task' }, providerBinding: launch.providerBinding } });
        if (undeclared || providerAccountId !== requester.requester.accountId) {
          await expect(assembled).rejects.toMatchObject({ code: 'credential_scope_denied' });
        } else {
          await expect(assembled).rejects.toBe(placed);
        }
        expect(placementReached).toBe(!undeclared);
      } finally {
        await owner.disposeNativeOperation();
        await launch.cleanupOnExit?.();
      }
    });
  });

  const rawConfig = JSON.stringify({ provider: { personal: { options: { apiKey: 'unprepared-key' } } } });
  it.each([
    { scenario: 'places a write-denied native Run', policy: { workspaceWrites: 'deny' as const }, env: {}, placed: true },
    { scenario: 'places a no-tools native Run', policy: { unlistedTools: 'deny' as const, allowedTools: [] }, env: {}, placed: true },
    { scenario: 'refuses raw config merged into a write-denied launch', policy: { workspaceWrites: 'deny' as const },
      env: { OPENCODE_CONFIG_CONTENT: rawConfig }, placed: false },
    { scenario: 'refuses native auth beside a write-denied launch', policy: { workspaceWrites: 'deny' as const },
      env: { OPENCODE_AUTH_CONTENT: 'unprepared-auth' }, placed: false },
  ])('$scenario without a prepared Provider', async ({ policy, env, placed: expectPlacement }) => {
    await withTempDir('native-opencode-child-', async cwd => {
      const ctx = createContextFixture({ managedServerBaseUrl: 'http://127.0.0.1:49199' });
      const signal = ctx.abort.signal;
      let placementReached = false;
      const owner = createExecutionRunNativeOperationOwner({
        ingress: { signal },
        agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
        resolveRequesterIdentity: async () => { placementReached = true; return { kind: 'isolated' as const,
          separationRequired: false, accountAutomation: true,
          requester: { serverId: 'home', accountId: 'requester', machineId: 'machine', installationId: 'installation' } }; },
        // A native-model Run has no Provider preparation for the host to read.
        providerEnvironmentKeys: OPENCODE_PROVIDER_OWNED_ENV_KEYS,
        machine: {
          readMemberFolderOwner: async () => { throw new Error('Unexpected member folder lookup'); },
          prepareNativeOperation: async () => { throw new Error('Unexpected OS preparation'); },
        },
      });
      const stopped = new Error('Stop before starting the native OpenCode process');
      vi.mocked(ctx.managedServices.supervise).mockImplementationOnce(async spec => {
        if (spec.mode.kind !== 'spawn') throw new Error('Expected owned OpenCode server');
        const launch = spec.mode.launch;
        const config = JSON.parse(launch.env?.OPENCODE_CONFIG_CONTENT ?? '{}');
        if ('workspaceWrites' in policy) {
          expect(config.permission).toMatchObject({ edit: 'deny' });
          expect(JSON.parse(launch.env?.OPENCODE_PERMISSION ?? '{}')).toMatchObject({ edit: 'deny' });
        } else {
          expect(config.agent[config.default_agent].permission).toEqual({ '*': 'deny' });
        }
        await owner.prepareNativeOperation(cwd, signal, 'native-child', launch);
        throw stopped;
      });
      const at = { updatedAtMs: 1 };
      try {
        const assembled = createOpenCodeServerRuntimeAssembly({ ctx, directory: cwd, executionRunId: 'native-child',
          endpoint: { mode: 'managed-spawn' }, env,
          request: { kind: 'create', runId: 'native-child', cwd, input: { text: 'Review this' },
            profile: { pluginId: 'happier.agent.opencode', localId: 'opencode' },
            configuration: { mode: { value: null, ...at }, model: { value: 'opencode/native-model', ...at },
              permissionIntent: { value: 'default', ...at }, options: {}, ...policy } } });
        if (expectPlacement) await expect(assembled).rejects.toBe(stopped);
        else await expect(assembled).rejects.toMatchObject({ code: 'credential_scope_denied' });
        expect(placementReached).toBe(expectPlacement);
      } finally { await owner.disposeNativeOperation(); }
    });
  });
});

describe.each([
  { agentId: 'codex', key: 'OPENAI_API_KEY', args: ['app-server'] },
  { agentId: 'kimi', key: 'KIMI_API_KEY', args: ['acp'] },
])('$agentId Run with a key its Session set', ({ agentId, key, args }) => {
  it.each([
    { scenario: 'launches for the Session’s person', accountId: 'person', sessionAccountId: 'person', marked: true, placed: true },
    { scenario: 'refuses another Account', accountId: 'someone-else', sessionAccountId: 'person', marked: true, placed: false },
    { scenario: 'refuses when the Session names no person', accountId: 'person', sessionAccountId: undefined, marked: true, placed: false },
    { scenario: 'refuses a value the Session did not set', accountId: 'person', sessionAccountId: 'person', marked: false, placed: false },
    { scenario: 'launches with the Saved Secret picked for the Run', accountId: 'person', sessionAccountId: 'person', marked: false, picked: key, placed: true },
    { scenario: 'launches somebody else’s Run with the Saved Secret they picked', accountId: 'someone-else', sessionAccountId: 'person', marked: true, picked: key, placed: true },
    { scenario: 'refuses another value when a different key was picked', accountId: 'person', sessionAccountId: 'person', marked: false, picked: 'OTHER_KEY', placed: false },
    { scenario: 'refuses another Account’s Session value when a different key was picked', accountId: 'someone-else', sessionAccountId: 'person', marked: true, picked: 'OTHER_KEY', placed: false },
  ])('$scenario', async ({ accountId, sessionAccountId, marked, picked, placed }: { accountId: string; sessionAccountId?: string;
    marked: boolean; picked?: string; placed: boolean }) => {
    const fixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: [`happier.agent.${agentId}`] } });
    const lifetime = new AbortController();
    try {
      await fixture.registry.activateContributionsOnDemand([{ pluginId: `happier.agent.${agentId}`, localId: agentId, family: 'agents' }]);
      const adapter = readLeasedAgentProviderBindingAdapter({ lease: fixture.lease, agentId });
      if (!adapter) throw new Error('Missing admitted Agent Provider contribution');
      const owner = createExecutionRunNativeOperationOwner({ ingress: { signal: lifetime.signal },
        agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
        resolveRequesterIdentity: async () => ({ kind: 'isolated', separationRequired: accountId !== 'person',
          requester: { serverId: 'home', accountId, machineId: 'machine', installationId: 'installation' } }),
        providerEnvironmentKeys: adapter.support.authIsolation.ownedEnvKeys, sessionAccountId, pickedSecretNames: picked ? [picked] : undefined,
        machine: { readMemberFolderOwner: async () => { throw new Error('Unexpected member folder lookup'); },
          prepareNativeOperation: async () => { throw new Error('Unexpected OS preparation'); } } });
      const env = { [key]: 'selected' };
      const prepared = owner.prepareNativeOperation(fixture.happyHomeDir, lifetime.signal, 'session-value-run',
        { env, ...(marked ? { sessionEnvironmentKeys: [key] } : {}) });
      if (!placed) {
        await expect(prepared).rejects.toMatchObject({ code: 'credential_scope_denied' });
        return;
      }
      const operation = await prepared;
      if (!operation) throw new Error('Missing admitted Run native operation');
      const launch = await authorizeResolvedProjectExecLaunchForHost({ agentIsolation: operation.agentIsolation,
        launch: { command: '/installed/agent', args, cwd: fixture.happyHomeDir, env }, signal: operation.signal, assertCurrent() {} });
      expect(launch.env[key]).toBe('selected');
      launch.release?.();
      await owner.disposeNativeOperation();
    } finally {
      lifetime.abort();
      await fixture.dispose();
    }
  });
});
