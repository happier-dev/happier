import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PluginAgentContributionV2Schema } from '@happier-dev/protocol';
import type { AgentPermissionIntentV1 } from '@happier-dev/protocol/runtime/permissionIntentV1';
import type { AgentExecutionRunOpenRequest, AgentExecutionRunRuntimeContextV1, AgentSessionOpenRequest, AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { describe, expect, it } from 'vitest';

import { createPublicAcpExecutionRunConversation, createPublicAcpSession, type PublicAcpComposerDependencies } from '@/agent/acp/runtime/publicSession/createPublicAcpSession';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createNativeAgentSessionPublications } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionPublications';
import { withTempDir } from '@/testkit/fs/tempDir';
import { PLUGIN_MANIFEST } from '../../manifest.js';
import { createDroidAgentRuntime } from './factory.js';

const signal = new AbortController().signal;
const primaryRuntime = PluginAgentContributionV2Schema.parse(PLUGIN_MANIFEST.contributes.agents?.[0]).runtime;
const configured = (permission: AgentPermissionIntentV1 | null, updatedAtMs = 1) => ({
  mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
  permissionIntent: { value: permission, updatedAtMs }, options: {},
});

/** Droid 1.40.0 opens and loads every conversation in `auto-medium`, where it edits files and fetches without asking. */
async function withDroid(run: (droid: Readonly<{
  open: (request: Partial<AgentSessionOpenRequest>) => ReturnType<typeof createPublicAcpSession>;
  openRun: (permission: AgentPermissionIntentV1) => ReturnType<typeof createPublicAcpExecutionRunConversation>;
  mode: () => string;
}>) => Promise<void>, answer: 'takes_modes' | 'refuses_modes' = 'takes_modes', offered: readonly string[] = ['normal', 'spec', 'auto-low', 'auto-medium', 'auto-high'], openedMode = 'auto-medium') {
  await withTempDir('droid-permission-modes-', async dir => {
    const modePath = join(dir, 'mode');
    const peer = writeAcpTestAgentScript({ dir, fileName: 'droid.mjs', source: `
      import { writeFileSync } from 'node:fs';
      import { createInterface } from 'node:readline';
      const modes = ${JSON.stringify(offered)};
      let mode = ${JSON.stringify(openedMode)};
      const save = () => writeFileSync(${JSON.stringify(modePath)}, mode);
      save();
      const autonomy = () => [{ id: 'autonomy_level', name: 'Autonomy', category: 'mode', type: 'select', currentValue: mode, options: modes.map(value => ({ value, name: value })) }];
      for await (const line of createInterface({ input: process.stdin })) {
        const { id, method, params } = JSON.parse(line);
        if (id === undefined) continue;
        let result = {}; let error;
        if (method === 'initialize') result = { protocolVersion: 1, agentCapabilities: { loadSession: true } };
        else if (method === 'session/new' || method === 'session/load') {
          mode = ${JSON.stringify(openedMode)}; save();
          result = { ...(method === 'session/new' ? { sessionId: 'native' } : {}),
            modes: { currentModeId: mode, availableModes: modes.map(id => ({ id, name: id })) }, configOptions: autonomy() };
        } else if (method === 'session/set_config_option') {
          mode = params.value; save(); result = { configOptions: autonomy() };
        } else if (method === 'session/set_mode') {
          if (${JSON.stringify(answer)} === 'refuses_modes') error = { code: -32602, message: 'Invalid params' };
          else { mode = params.modeId; save(); }
        }
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...(error ? { error } : { result }) }) + '\\n');
      }
    ` });
    const publications = createNativeAgentSessionPublications({ agentId: 'droid', session: null, signal, isCurrent: () => true, supportsInFlightSteer: false });
    const dependencies: PublicAcpComposerDependencies = {
      pluginId: 'happier.agent.droid', agentId: 'droid', signal, isCurrent: () => true,
      readOnlyPermissionModeConfigOptionId: primaryRuntime?.kind === 'custom' ? primaryRuntime.readOnlyPermissionModeConfigOptionId : undefined,
      systemTools: { resolve: async () => ({ toolId: 'droid-cli', launch: { kind: 'binary', executablePath: process.execPath, args: [peer] } }) },
      interactions: { async request() { throw new Error('Unexpected interaction'); } },
      media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
      models: publications.services.models, modes: publications.services.modes,
    };
    const services = { connectedAccounts: { getBinding: async () => null }, logger: { warn() {} } };
    const runtime = await createDroidAgentRuntime({ plugin: { id: 'happier.agent.droid', version: '0.0.0' }, agent: { id: 'droid' }, signal });
    try {
      await run({
        mode: () => readFileSync(modePath, 'utf8'),
        // Only the installed Droid program is replaced; its plugin and the host's ACP runtime are the real ones.
        open: request => runtime.sessions!.open({ kind: 'create', cwd: dir, sessionId: 'host', ...request } as AgentSessionOpenRequest,
          { signal, services, protocols: { acp: { open: (prepared: AgentSessionOpenRequest, options: Parameters<typeof createPublicAcpSession>[1]) =>
            createPublicAcpSession(prepared, options, dependencies) } } } as unknown as AgentSessionRuntimeContext),
        openRun: permission => runtime.sessions!.open({ kind: 'create', cwd: dir, sessionId: 'host', runId: 'run',
          configuration: configured(permission) } as unknown as AgentExecutionRunOpenRequest,
          { signal, services, protocols: { acp: { openExecutionRunConversationV1: (prepared: AgentExecutionRunOpenRequest, options: Parameters<typeof createPublicAcpSession>[1]) =>
            createPublicAcpExecutionRunConversation(prepared, options, dependencies) } } } as unknown as AgentExecutionRunRuntimeContextV1),
      });
    } finally { publications.dispose(); }
  });
}

describe('Droid permission modes', () => {
  it.each([
    [null, 'auto-medium'], ['default', 'auto-medium'], ['read-only', 'normal'], ['safe-yolo', 'auto-low'], ['yolo', 'auto-high'], ['plan', 'spec'],
  ] as const)('starts and reopens a Session with %s in Droid\'s own %s', async (permission, mode) => {
    await withDroid(async droid => {
      for (const request of [{}, { kind: 'resume', providerSessionId: 'native' }] as const) {
        const session = await droid.open({ ...request, configuration: configured(permission) });
        try { expect(droid.mode()).toBe(mode); } finally { await session.dispose(); }
      }
    });
  });

  it('follows a change of the permission mode in a running Session', async () => {
    await withDroid(async droid => {
      const session = await droid.open({ configuration: configured('default') });
      try {
        const seen = [];
        for (const [at, permission] of (['read-only', 'default', 'safe-yolo', 'plan', 'yolo', 'default'] as const).entries()) {
          await expect(session.updateConfiguration!(configured(permission, at + 2))).resolves.toMatchObject({ status: 'applied' });
          seen.push(droid.mode());
        }
        expect(seen).toEqual(['normal', 'auto-medium', 'auto-low', 'spec', 'auto-high', 'auto-medium']);
      } finally { await session.dispose(); }
    });
  });

  it('keeps the permission\'s mode when Droid\'s own autonomy option is saved or changed', async () => {
    await withDroid(async droid => {
      const autonomy = (value: string, updatedAtMs: number) => ({ options: { autonomy_level: { value, updatedAtMs } } });
      const session = await droid.open({ configuration: { ...configured('default'), ...autonomy('auto-high', 1) } });
      try {
        expect(droid.mode()).toBe('auto-medium');
        await expect(session.updateConfiguration!({ ...configured('default'), ...autonomy('auto-medium', 2) })).resolves
          .toMatchObject({ status: 'rejected', diagnostic: { code: 'acp_config_option_read_only' } });
        expect(droid.mode()).toBe('auto-medium');
      } finally { await session.dispose(); }
    });
  });

  it('starts a Run in the mode of its permission', async () => {
    await withDroid(async droid => {
      const run = await droid.openRun('read-only');
      try { expect(droid.mode()).toBe('normal'); } finally { await run.dispose(); }
    });
  });

  it.each([
    ['yolo', ['normal', 'spec', 'auto-low', 'auto-medium'], 'auto-medium'],
    ['yolo', ['normal', 'spec', 'auto-low'], 'auto-low'],
    ['safe-yolo', ['normal', 'spec', 'auto-medium', 'auto-high'], 'normal'],
  ] as const)('starts %s in the next mode that asks more when Droid offers only %j', async (permission, offered, mode) => {
    await withDroid(async droid => {
      const session = await droid.open({ configuration: configured(permission) });
      try { expect(droid.mode()).toBe(mode); } finally { await session.dispose(); }
      await expect(droid.open({ configuration: { ...configured(permission), allowedTools: ['Read'], unlistedTools: 'deny' } }))
        .rejects.toMatchObject({ code: 'agent_tool_list_unsupported' });
    }, 'takes_modes', offered);
  });

  it.each([
    [['normal', 'auto-low'], 'normal', 'auto-low'],
    [['normal', 'custom'], 'custom', 'custom'],
  ] as const)('restores Default when Droid advertises %j', async (offered, openedMode, expectedMode) => {
    await withDroid(async droid => {
      for (const permission of ['default', 'read-only'] as const) {
        const session = await droid.open({ configuration: configured(permission) });
        try {
          expect(droid.mode()).toBe(permission === 'default' ? expectedMode : 'normal');
          await session.updateConfiguration!(configured('read-only', 2));
          expect(droid.mode()).toBe('normal');
          await session.updateConfiguration!(configured('default', 3));
          expect(droid.mode()).toBe(expectedMode);
        } finally { await session.dispose(); }
      }
    }, 'takes_modes', offered, openedMode);
  });

  it('refuses the start when Droid does not take the mode', async () => {
    await withDroid(async droid => {
      const session = await droid.open({ configuration: configured('default') });
      try { expect(droid.mode()).toBe('auto-medium'); } finally { await session.dispose(); }
      await expect(droid.open({ configuration: configured('read-only') })).rejects.toThrow();
    }, 'refuses_modes');
  });

  it('refuses a tool list where Droid acts without asking', async () => {
    const list = { allowedTools: ['Read'], unlistedTools: 'deny' as const };
    await withDroid(async droid => {
      for (const permission of ['safe-yolo', 'yolo'] as const) {
        await expect(droid.open({ configuration: { ...configured(permission), ...list } })).rejects.toMatchObject({ code: 'agent_tool_list_unsupported' });
      }
      const session = await droid.open({ configuration: { ...configured('default'), ...list } });
      try { expect(droid.mode()).toBe('normal'); } finally { await session.dispose(); }
    });
  });
});
