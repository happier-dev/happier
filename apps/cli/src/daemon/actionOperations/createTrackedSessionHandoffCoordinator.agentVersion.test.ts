import { chmod, mkdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import axios from 'axios';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { buildOpenCodeRuntimeIdentityDescriptorV1 } from '@happier-dev/plugins-opencode/agent/identity/runtimeDescriptor';

// Load the real dynamic Machine API graph during collection, not the test deadline.
import '@/api/api';
import { registerMachineSessionHandoffRpcHandlers } from '@/api/machine/sessionHandoff/handlers';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createWorkspaceSyncHandoffAdapter } from '@/workspaces/sync/workspaceSyncHandoffAdapter';
import { computeWorkspaceSyncPolicyDigest } from '@/workspaces/sync/workspaceSyncTypes';

import { createTrackedSessionHandoffCoordinator } from './createTrackedSessionHandoffCoordinator';

const sessionId = `c${'v'.repeat(24)}`;

describe('a move to a computer whose Agent version cannot open the conversation', () => {
  let fixture: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | null = null;
  beforeAll(async () => {
    fixture = await createAdmittedPluginRuntimeFixture({
      controller: pluginReloadController, runtimeOptions: { pluginIds: ['happier.agent.opencode'] },
    });
  });
  afterAll(async () => { await fixture?.dispose(); });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

  // Outputs of `opencode --version` from the released 1.19.6 and 2.6.7 binaries.
  it.each([
    { source: '1.19.6', target: 'opencode v2.6.7', names: /OpenCode 1\b.*OpenCode 2\b/u },
    { source: 'opencode v2.6.7', target: '1.19.6', names: /OpenCode 2\b.*OpenCode 1\b/u },
    { source: 'opencode v2.6.7', target: 'opencode v2.6.7', names: null, explicitAuto: true },
    { source: '1.14.41', target: '1.19.6', names: null },
    { source: '1.19.6', target: null, names: null },
    { source: '1.19.6', target: '1.19.6', names: null, missingCarrier: 'conversation' },
    { source: '1.19.6', target: '1.19.6', names: null, missingCarrier: 'copy_once' },
    { source: '1.19.6', target: '1.19.6', names: null, missingCarrier: 'filled_copy_once' },
    { source: '1.19.6', target: '1.19.6', names: null, targetDisabled: true },
  ])('from $source to $target is decided before the source starts ($missingCarrier, disabled=$targetDisabled)', async ({ source, target, names, missingCarrier, targetDisabled, explicitAuto }) => {
    await withTempDir('handoff-agent-version-', async root => {
      const executable = join(root, 'opencode');
      const install = async (version: string) => {
        await writeFile(executable, `#!/bin/sh\necho '${version}'\n`);
        await chmod(executable, 0o755);
      };
      vi.stubEnv('HAPPIER_OPENCODE_PATH', executable);
      vi.spyOn(axios, 'get').mockImplementation(async url => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
        const providerSessionId = 'ses_0199b7a4c3f0AbCdEfGhIjKlMn';
        if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: createSessionRecordFixture({ id: sessionId,
          encryptionMode: 'plain', dataEncryptionKey: null, share: null,
          metadata: JSON.stringify({ machineId: 'source', path: root, runtimeDescriptorV1: buildOpenCodeRuntimeIdentityDescriptorV1({
            backendMode: 'server', providerSessionId,
            ...(explicitAuto ? { cliGeneration: 'auto', cliGenerationChoice: { value: 'auto', updatedAtMs: 1 } } : {}),
          }), opencodeSessionId: providerSessionId }) }) } };
        throw new Error(`Unexpected Home read ${path}`);
      });
      vi.spyOn(axios, 'request').mockImplementation(async config => await axios.get(config.url!, config));

      const receiving = new RpcHandlerManager({ scopePrefix: 'target', localMachineId: 'target', encryptionMode: 'plain',
        authorizeRequest: async () => ({ ok: true }), logger: () => undefined });
      registerMachineSessionHandoffRpcHandlers({ rpcHandlerManager: receiving, localMachineId: 'target',
        runtimeConfig: { activeServerDir: root },
        ...(!missingCarrier ? { acquirePayloadTransport: async () => { throw new Error('Preflight attempted a payload transfer'); } } : {}),
        readHandoffTargetMachineMetadata: () => ({ status: 'ready', metadataVersion: 1, metadata: {} }) });
      const callMachine = vi.fn<NonNullable<Parameters<typeof createTrackedSessionHandoffCoordinator>[0]['callMachine']>>(
        async ({ method, request }) => {
          if (method === RPC_METHODS.DAEMON_SESSION_HANDOFF_WORKSPACE_CAPTURE_V3) return { ok: false, errorCode: 'workspace_capture_started' };
          expect(method).toBe(RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V3_GET);
          expect(request).toMatchObject({ agentBundle: { agentId: 'opencode',
            format: explicitAuto ? 'v2:auto' : source.startsWith('opencode v2') ? 'v2' : 'v1' } });
          // The same process stands in for the other computer, which has its own OpenCode.
          if (target === null) await unlink(executable);
          else await install(target);
          if (targetDisabled) {
            const targetRuntime = await createAdmittedPluginRuntimeFixture({
              controller: pluginReloadController, runtimeOptions: { pluginIds: [] },
            });
            onTestFinished(() => targetRuntime.dispose());
          }
          return await receiving.invokeLocal(method, request, { rpcContext: { machineAdmission: {
            actorAccountId: 'alice', custodianAccountId: 'alice', machineId: 'target',
            installationId: 'target-installation', role: 'manage', encryptionMode: 'plain' } } });
        });
      const coordinate = createTrackedSessionHandoffCoordinator({ expectedAccountServerId: 'server-1',
        readCredentials: async () => ({ token: 'owner-token', encryption: null }),
        callMachine,
        workspaceSyncAdapter: createWorkspaceSyncHandoffAdapter({ sync: {} as never,
          bootstrap: async () => { throw new Error('Unexpected workspace bootstrap'); } }),
      });
      await install(source);
      const start = vi.fn(async () => ({ ok: false as const, errorCode: 'source_started', error: 'source_started' }));
      const targetPath = join(root, 'target');
      await mkdir(targetPath);
      if (missingCarrier === 'filled_copy_once') await writeFile(join(targetPath, 'keep.txt'), 'existing work');
      const copyOnce = missingCarrier === 'copy_once' || missingCarrier === 'filled_copy_once';
      const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };

      const result = await coordinate({ operationId: 'version-check',
        actionInput: { sessionId, targetMachineId: 'target', targetPath, stateTransfer: 'transfer',
          ...(copyOnce ? { accountServerId: 'server-1',
            workspaceAction: { kind: 'copy_once', contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) } } } : {}) },
        start, signal: new AbortController().signal, publishOwnerUpdate: vi.fn() });

      // Another Account's own question gets no answer about this computer's Agent.
      expect(await receiving.invokeLocal(RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V3_GET, {
        sessionId, sourceMachineId: 'source', targetMachineId: 'target', targetPath: '/target', sourceSessionStorageMode: 'persisted',
        agentBundle: { agentId: 'opencode', format: 'v1' },
      }, { rpcContext: { machineAdmission: { actorAccountId: 'mallory', custodianAccountId: 'alice', machineId: 'target',
        installationId: 'target-installation', role: 'use', encryptionMode: 'plain' } } })).toMatchObject({ protocolVersion: 3 });
      if (missingCarrier) {
        expect(result).toMatchObject({ ok: false, errorCode: 'machine_carrier_unavailable' });
        expect(callMachine.mock.calls.map(([request]) => request.method)).toEqual([RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V3_GET]);
        expect(start).not.toHaveBeenCalled();
      } else if (targetDisabled) {
        expect(result).toMatchObject({ ok: false, errorCode: 'handoff_unsupported' });
        expect(start).not.toHaveBeenCalled();
      } else if (target === null) {
        expect(result).toMatchObject({ ok: false, errorCode: 'agent_cli_missing' });
        expect(start).not.toHaveBeenCalled();
      } else if (names) {
        expect(result).toMatchObject({ ok: false, errorCode: 'handoff_target_agent_version_unsupported', error: expect.stringMatching(names) });
        expect(start).not.toHaveBeenCalled();
      } else {
        expect(result).toMatchObject({ errorCode: 'source_started' });
      }
    });
  });
});
