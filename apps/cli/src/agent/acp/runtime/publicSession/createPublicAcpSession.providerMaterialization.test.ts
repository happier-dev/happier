import { PluginAgentContributionV2Schema } from '@happier-dev/protocol';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { parsePluginManifest } from '@happier-dev/plugin-sdk/manifest';
import type { AgentSessionOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';
import { KIMI_PLUGIN } from '@happier-dev/plugins-kimi/manifest';

import { composeProviderBindingMaterialization } from '@/providers/spawn/compose';
import { authorizeResolvedAgentNativeExecLaunchForHost, createStablePluginExecService, createStableRunnerPluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { deriveAgentIsolationMemberIdentity } from '@/daemon/agentIsolation/provisioning';
import { withTempDir } from '@/testkit/fs/tempDir';
import { readAgentLaunchFrame, type AgentLaunchPayload } from '@/daemon/agentIsolation/agentLaunchFrame';
import { executeAgentLaunchPayload } from '@/daemon/agentIsolation/agentLaunchShim';
import { createAcpSessionRuntimeContextFixture } from '@/agent/acp/testkit/runtimeContextFixture';
import { createKimiAgentRuntime } from '../../../../../../../packages/plugins/kimi/src/agent/runtime/factory';
import { createPublicAcpSession, type PublicAcpComposerDependencies } from './createPublicAcpSession';

describe('ACP config an Agent generated itself', () => {
  it('names it to the launch admission of a Run', async () => {
    await withTempDir('acp-host-policy-', async root => {
      const signal = new AbortController().signal;
      let launched: unknown;
      const captured = new Error('Launch captured before process start');
      const exec = createStableRunnerPluginExecService({ signal, isOccurrenceCurrent: () => true,
        agentCli: { checkReadiness: async () => ({ launchable: [] }) },
        resolveSystemTool: async () => { throw new Error('Already resolved'); },
        resolveExecutable: async () => ({ command: process.execPath }),
        authorizeLaunch: async () => { throw new Error('Unexpected public launch'); },
        authorizeResolvedAgentNativeLaunch: async launch => { launched = launch; throw captured; } });
      await expect(createPublicAcpSession({ kind: 'create', sessionId: 'host-policy', cwd: root }, {
        transport: { kind: 'stdio', executable: { kind: 'systemTool', id: 'fixture-cli' }, env: { FIXTURE_CONFIG: '{}' } },
        hostPolicyEnvKeys: ['FIXTURE_CONFIG'],
      }, { pluginId: 'fixture.agent', agentId: 'fixture', signal, isCurrent: () => true, exec,
        resolveHostLaunch: () => ({ command: process.execPath, args: [], env: { FIXTURE_CONFIG: '{}' }, unsetEnv: [], timeouts: {}, release() {} }),
        systemTools: { resolve: async () => { throw new Error('Already resolved'); } },
        interactions: { async request() { throw new Error('Unexpected interaction'); } },
        media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
        models: { bind() { throw new Error('Launch captured before model binding'); } },
        modes: { bind() { throw new Error('Launch captured before mode binding'); } },
      })).rejects.toBe(captured);
      expect(launched).toMatchObject({ env: { FIXTURE_CONFIG: '{}' }, hostPolicyEnvKeys: ['FIXTURE_CONFIG'] });
    });
  });
});

describe('ACP Provider files in a member launch', () => {
  it.skipIf(process.platform !== 'linux').each(['argument', 'environment', 'native-root'] as const)(
    'publishes the declared %s settings file without changing member native config', async placement => {
      await withTempDir('acp-member-provider-', async root => {
        const memberHome = join(root, 'member');
        const runtimeHome = join(memberHome, 'session');
        const nativeHome = join(runtimeHome, 'native-home');
        await mkdir(nativeHome, { recursive: true, mode: 0o700 });
        const nativeSettings = join(nativeHome, 'settings.json');
        await writeFile(nativeSettings, '{"native":"retained"}', { mode: 0o600 });
        const providerFile = placement === 'native-root' ? 'config.toml' : 'provider.json';
        const composed = await composeProviderBindingMaterialization({ materializationBaseDir: join(root, 'daemon', 'providers'),
          materialization: { v: 1, kind: 'configFile', env: [], files: [{ relativePath: providerFile, utf8: '{"provider":"selected"}' }] } });
        const controller = new AbortController();
        try {
          if (composed.launchMaterialization.kind !== 'configFile') throw new Error('Expected Provider file');
          const sourceRoot = composed.launchMaterialization.rootPath;
          const sourceFile = join(sourceRoot, providerFile);
          const capture = join(root, 'capture.json');
          const script = join(root, 'native.mjs');
          await writeFile(script, `
            import { readFileSync, writeFileSync } from 'node:fs';
            const config = process.env.PROVIDER_SETTINGS ?? process.argv[2] ?? process.env.NATIVE_HOME + ${JSON.stringify('/' + providerFile)};
            writeFileSync(${JSON.stringify(capture)}, JSON.stringify({ config, settings: JSON.parse(readFileSync(config, 'utf8')) }));
          `);
          const requester = { serverId: 'home', accountId: 'requester', machineId: 'machine', installationId: 'install' };
          const memberIdentity = { ...deriveAgentIsolationMemberIdentity({ homeServerIdentityId: 'home', requester }),
            home: memberHome, agentUid: process.getuid!(), agentGid: process.getgid!() };
          const daemonExec = createStablePluginExecService({ signal: controller.signal, isOccurrenceCurrent: () => true,
            environment: {}, resolveExecutable: async () => ({ command: process.execPath }), resolvePath: async () => root,
            requesterIdentity: { kind: 'isolated', separationRequired: false, requester },
            agentIsolation: { read: () => ({ enabled: true, status: { kind: 'effective', platform: 'linux' },
              workspaceRoots: [root], memberIdentity,
              localTransport: { agentUid: memberIdentity.agentUid, agentGid: memberIdentity.agentGid },
              launch: { managedHappierBinaryPath: '/fixture/provider-materials', runtimeHome,
                environment: { NATIVE_HOME: nativeHome }, selectedEnvironmentKeys: ['PROVIDER_SETTINGS', 'NATIVE_HOME'],
                selectedMaterials: [], sessionMcpContext: { v: 1, socketPath: join(root, 'mcp.sock'), bearerToken: 'fixture' } } }) } });
          let payload: AgentLaunchPayload | undefined;
          const captured = new Error('RPC response captured before process launch');
          // This callback is the runner-to-daemon transport boundary. The real
          // native finalizer supplies its frame; no internal owner is replaced.
          const exec = createStableRunnerPluginExecService({ signal: controller.signal, isOccurrenceCurrent: () => true,
            agentCli: daemonExec.agentCli,
            resolveSystemTool: async () => { throw new Error('Already resolved'); },
            resolveExecutable: async () => ({ command: process.execPath }),
            authorizeLaunch: async () => { throw new Error('Unexpected public launch'); },
            authorizeResolvedAgentNativeLaunch: async (launch, options) => {
              const finalized = await authorizeResolvedAgentNativeExecLaunchForHost(daemonExec, launch, options?.signal,
                undefined, options?.agentLaunchKind);
              try {
                const frame = await readAgentLaunchFrame(Readable.from([Buffer.from(finalized.stdinPreamble!)], { objectMode: false }));
                if ('action' in frame) throw new Error('Expected native launch frame');
                payload = frame;
              } finally { await finalized.release(); }
              throw captured;
            },
          });
          const dependencies: PublicAcpComposerDependencies = {
            pluginId: 'fixture.agent', agentId: 'fixture', signal: controller.signal, isCurrent: () => true, exec,
            resolveHostLaunch: () => ({ command: process.execPath, args: [script, ...(placement === 'argument' ? [sourceFile] : [])],
              env: { ...(placement === 'environment' ? { PROVIDER_SETTINGS: sourceFile }
                : placement === 'native-root' ? { NATIVE_HOME: sourceRoot } : {}) },
              unsetEnv: [], timeouts: {}, release() {} }),
            systemTools: { resolve: async () => { throw new Error('Already resolved'); } },
            interactions: { async request() { throw new Error('Unexpected interaction'); } },
            media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
            models: { bind() { throw new Error('Launch captured before model binding'); } },
            modes: { bind() { throw new Error('Launch captured before mode binding'); } },
          };
          const request: AgentSessionOpenRequest = { kind: 'create', sessionId: 'provider', cwd: root,
            providerBinding: { connectionId: 'provider', model: { id: 'selected', name: 'Selected' },
              upstream: { protocol: 'openai-chat', normalizedUrl: 'https://provider.example/v1', credential: 'none' },
              materialization: composed.launchMaterialization } };
          const opening = placement === 'native-root' ? (async () => {
            const parsed = parsePluginManifest(KIMI_PLUGIN.manifest);
            if (!parsed.ok) throw new Error('Invalid Kimi manifest');
            const agent = PluginAgentContributionV2Schema.parse(parsed.manifest.contributes.agents?.find(agent => agent.id === 'kimi'));
            const fixture = createAcpSessionRuntimeContextFixture({ agent, pluginId: parsed.manifest.id,
              sessionId: request.sessionId, directory: root, signal: controller.signal,
              protocols: { acp: { open: (request, options) => createPublicAcpSession(request, options, dependencies),
                openExecutionRunConversationV1: async () => { throw new Error('Unexpected Run'); } } } });
            try {
              const runtime = await createKimiAgentRuntime({ plugin: { id: parsed.manifest.id, version: parsed.manifest.version },
                agent: { id: 'kimi' }, signal: controller.signal });
              return await runtime.sessions!.open(request, fixture.context);
            } finally { await fixture.dispose(); }
          })() : createPublicAcpSession(request,
            { transport: { kind: 'stdio', executable: { kind: 'systemTool', id: 'fixture-cli' } } }, dependencies);
          await expect(opening).rejects.toBe(captured);
          expect(payload).toBeDefined();
          const projectedPath = placement === 'argument' ? payload!.args[1]
            : placement === 'environment' ? payload!.environment.PROVIDER_SETTINGS : join(payload!.environment.NATIVE_HOME!, providerFile);
          if (placement === 'native-root') expect(projectedPath).toBe(join(nativeHome, providerFile));
          else expect(projectedPath).toMatch(`${runtimeHome}/files/required/`);
          expect(payload!.selectedMaterials).toContainEqual({
            relativePath: projectedPath!.slice(runtimeHome.length + 1), contentBase64: Buffer.from('{"provider":"selected"}').toString('base64'),
          });
          const output = new Writable({ write(_chunk, _encoding, done) { done(); } });
          const otherMemberHome = join(root, 'other-member');
          await mkdir(otherMemberHome, { mode: 0o700 });
          await expect(executeAgentLaunchPayload(payload!, { agentHome: otherMemberHome,
            input: Readable.from([]), stdout: output, stderr: output }))
            .rejects.toMatchObject({ code: 'agent_launch_material_invalid' });
          await expect(stat(projectedPath!)).rejects.toMatchObject({ code: 'ENOENT' });
          const result = await executeAgentLaunchPayload(payload!, { agentHome: memberHome,
            input: Readable.from([]), stdout: output, stderr: output });
          expect(result.code).toBe(0);
          const observed = JSON.parse(await readFile(capture, 'utf8'));
          expect(observed.settings).toEqual({ provider: 'selected' });
          await expect(stat(projectedPath!)).rejects.toMatchObject({ code: 'ENOENT' });
          expect(await readFile(nativeSettings, 'utf8')).toBe('{"native":"retained"}');
        } finally { controller.abort(); composed.cleanup?.(); }
      });
    });
});
