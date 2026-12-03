import { Readable } from 'node:stream';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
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

it.skipIf(process.platform !== 'linux').each(['fx', 'kimi'])('keeps the admitted %s Run config and history home through preflight and ACP', async agentId => {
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
    owner = createExecutionRunNativeOperationOwner({ ingress: { signal: lifetime.signal }, agentIsolation: machine,
      resolveRequesterIdentity: async () => requester,
      providerEnvironmentKeys: adapter.support.authIsolation.ownedEnvKeys,
      providerLaunch: { agentId, descriptor: nativeHome.descriptor, read: async () => ({ environment, memberNativeConfig: provider!.memberNativeConfig }) },
      machine: { readMemberFolderOwner: async () => null,
        prepareNativeOperation: input => prepareRequesterNativeOperation(input, { machine, homeServerIdentityId: requester.homeServerIdentityId,
          machineId: 'machine', installationId: 'installation' }) },
    });
    const operation = await owner.prepareNativeOperation(fixture.happyHomeDir, lifetime.signal, 'attached-run');
    if (!operation) throw new Error('Missing admitted Run native operation');
    const expectedRoot = resolveConnectedServiceMaterializedRootDir({ baseDir: member.home, agentId, materializationKey: 'attached-run' });
    for (const args of [['status'], ['--acp']]) {
      const launch = await authorizeResolvedProjectExecLaunchForHost({ agentIsolation: operation.agentIsolation,
        launch: { command: '/installed/agent', args, cwd: fixture.happyHomeDir, env: {} },
        signal: operation.signal, assertCurrent() {} });
      const frame = await readAgentLaunchFrame(Readable.from([launch.stdinPreamble!], { objectMode: false }), undefined, true);
      if ('action' in frame) throw new Error('Expected native Agent payload');
      expect(frame.runtimeHome).toBe(expectedRoot);
      expect(frame.retireOperationRuntime).toBeUndefined();
      expect(frame.environment[agentId === 'fx' ? 'FX_HOME' : 'KIMI_CODE_HOME']).toBe(join(expectedRoot, 'native-home', ...(agentId === 'fx' ? ['.fx'] : [])));
      expect(frame.selectedMaterials.map(file => file.relativePath)).toContain(agentId === 'fx' ? 'native-home/.fx/settings.json' : 'native-home/config.toml');
      const config = frame.selectedMaterials.find(file => file.relativePath.endsWith(agentId === 'fx' ? 'settings.json' : 'config.toml'))!;
      expect(Buffer.from(config.contentBase64, 'base64').toString()).toContain('run-selected');
      expect(frame.environment.HAPPIER_SESSION_MCP_CONTEXT_FILE).toBeUndefined();
      launch.release?.();
    }
    await owner.disposeNativeOperation();
    expect(retiredHomes).not.toContain(expectedRoot);
    expect(retiredHomes).toHaveLength(1);
  } finally {
    await owner?.disposeNativeOperation();
    await provider?.cleanup?.();
    spy.mockRestore();
    await fixture.dispose();
  }
}, 120_000);
