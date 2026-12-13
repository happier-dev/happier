import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';
import type { AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';

import { createAcpSessionRuntimeContextFixture } from '@/agent/acp/testkit/runtimeContextFixture';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createNativeAgentSessionPublications } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionPublications';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { projectAgentPreflightSessionControlsCatalogEntry } from '@/plugins/projection/registry/agentCatalogEntryHooks';
import { readAgentPrimaryRuntime } from '@/plugins/projection/registry/agentContributionDefinition';
import { resolveBuiltInContributions } from '@/plugins/projection/registry/resolveBuiltInContributions';
import { BUNDLED_FIRST_PARTY_PLUGIN_METADATA } from '@/plugins/projection/registry/sources/generatedBundledPluginManifests';
import { writeExecutableShimSync } from '@/testkit/fs/executableShim';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createCopilotAgentRuntime } from '../../../../../../../packages/plugins/copilot/src/agent/runtime/factory';
import { createPublicAcpSession } from './createPublicAcpSession';

describe('Copilot native permission policy', () => {
  it('keeps the indexed first-party vendor mode read-only in draft preflight and the running Session', async () => {
    await withTempDir('copilot-permissions-config-', async dir => {
      const peer = writeAcpTestAgentScript({ dir, fileName: 'peer.mjs', source: String.raw`
        import { writeFileSync } from 'node:fs';
        import { createInterface } from 'node:readline';
        let mode = 'off';
        const permissions = () => [{ id: 'allow_all', name: 'Permissions', category: 'permissions', type: 'select',
          currentValue: mode, options: [
            { value: 'off', name: 'Manual' }, { value: 'auto', name: 'Assisted' }, { value: 'on', name: 'Allow All' },
          ] }];
        for await (const line of createInterface({ input: process.stdin })) {
          const { id, method, params } = JSON.parse(line);
          if (id === undefined) continue;
          let result = {};
          if (method === 'initialize') result = { protocolVersion: 1, agentCapabilities: {} };
          else if (method === 'session/new') result = { sessionId: 'native-copilot', configOptions: permissions() };
          else if (method === 'session/set_config_option' && params.configId === 'allow_all') {
            writeFileSync('permission-set', 'attempted');
            mode = params.value;
            result = { configOptions: permissions() };
          }
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
        }
      ` });
      const identity = { pluginId: 'happier.agent.copilot', localId: 'copilot' };
      const [copilot] = resolveBuiltInContributions({ agentIdentity: identity }).agents;
      const metadata = BUNDLED_FIRST_PARTY_PLUGIN_METADATA.find(entry => entry.pluginId === identity.pluginId);
      if (copilot?.richDefinition?.provenance !== 'first_party' || !metadata) {
        throw new Error('Missing indexed first-party Copilot declaration');
      }
      const agent = copilot.richDefinition.definition;
      const plugin = { id: metadata.pluginId, version: metadata.packageVersion };
      const readOnlyPermissionModeConfigOptionId = readAgentPrimaryRuntime(agent)?.readOnlyPermissionModeConfigOptionId;
      expect.soft(readOnlyPermissionModeConfigOptionId).toBe('allow_all');
      const sessionId = 'copilot-options';
      const signal = new AbortController().signal;
      const configuration = { mode: { value: null, updatedAtMs: 1 }, model: { value: null, updatedAtMs: 1 },
        permissionIntent: { value: 'default' as const, updatedAtMs: 1 }, options: { allow_all: { value: 'on', updatedAtMs: 1 } } };
      const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
      const executable = writeExecutableShimSync({ dir, fileName: process.platform === 'win32' ? 'copilot.cmd' : 'copilot',
        contents: process.platform === 'win32' ? `@echo off\r\n"${process.execPath}" "${peer}" %*\r\n`
          : `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(peer)} "$@"\n`,
      });
      const command = { toolId: 'copilot-cli', args: [] };
      const draftInput = { agentDefinition: agent, agentId: agent.id,
        preflightSessionControls: { catalogs: { kind: 'acp' as const, command } },
        systemTools: [{ id: command.toolId, title: 'Copilot', executableNames: [executable] }],
        retirementSignal: signal, isCurrent: () => !signal.aborted,
      };
      const draft = projectAgentPreflightSessionControlsCatalogEntry(draftInput);
      const adapter = await draft.getPreflightSessionControlsProbeAdapter!();
      const controls = await adapter!.probeConfigOptionsRaw!({ cwd: dir, timeoutMs: 10_000,
        accountSettings: null, configOptionOverrides: { allow_all: 'on' } });
      expect.soft(existsSync(join(dir, 'permission-set'))).toBe(false);
      expect.soft(controls).toMatchObject({ configOptions: [] });
      const publications = createNativeAgentSessionPublications({ agentId: agent.id, session: null, signal,
        isCurrent: () => !signal.aborted, supportsInFlightSteer: false });
      const unavailable = createUnavailablePluginServices();
      const fixture = createAcpSessionRuntimeContextFixture({ agent, pluginId: plugin.id, sessionId, directory: dir, signal, publications,
        services: { ...unavailable, connectedAccounts: { ...unavailable.connectedAccounts, getBinding: async () => null } },
        protocols: { acp: { open: (request, options) => createPublicAcpSession(request, options, {
          pluginId: plugin.id, agentId: agent.id, signal, isCurrent: () => !signal.aborted,
          readOnlyPermissionModeConfigOptionId,
          systemTools: { resolve: async () => ({ toolId: 'copilot-cli', launch: { kind: 'binary', executablePath: process.execPath, args: [peer] } }) },
          interactions: { async request() { throw new Error('Unexpected interaction'); } },
          media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
          models: publications.services.models, modes: publications.services.modes,
        }), async openExecutionRunConversationV1() { throw new Error('Unexpected execution run'); } } },
      });
      try {
        const runtime = await createCopilotAgentRuntime({ plugin, agent: { id: agent.id }, signal });
        const session = await runtime.sessions!.open({ kind: 'create', cwd: dir, sessionId, configuration }, fixture.context);
        const events: AgentSessionRuntimeEvent[] = [];
        const subscription = session.watch(event => events.push(event));
        const nativePolicy = () => events.findLast(event => event.kind === 'config-options')
          ?.configOptions.find(option => option.id === 'allow_all');
        try {
          await vi.waitFor(() => expect(nativePolicy()).toBeDefined());
          expect.soft(nativePolicy()?.currentValue).toBe('off');
          await expect.soft(session.updateConfiguration!({
            ...configuration, options: { allow_all: { value: 'auto', updatedAtMs: 2 } },
          })).resolves.toMatchObject({ status: 'rejected', diagnostic: { code: 'acp_config_option_read_only' } });
          expect.soft(nativePolicy()).toMatchObject({
            category: 'vendor-permission-mode', currentValue: 'off',
            options: expect.arrayContaining([expect.objectContaining({ value: 'off', name: 'Manual' })]),
          });
        } finally {
          subscription.dispose();
          await session.dispose();
        }
      } finally { await fixture.dispose(); }
    });
  });
});
