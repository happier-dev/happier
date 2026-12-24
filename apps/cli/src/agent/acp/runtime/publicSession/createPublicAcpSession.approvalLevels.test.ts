import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PluginAgentContributionV2Schema } from '@happier-dev/protocol';
import type { AgentPermissionIntentV1 } from '@happier-dev/protocol/runtime/permissionIntentV1';
import { describe, expect, it } from 'vitest';

import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createNativeAgentSessionPublications } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionPublications';
import { withTempDir } from '@/testkit/fs/tempDir';
import { FX_PERMISSION_MODE_MAPPING } from '../../../../../../../packages/plugins/fx/src/agent/acp/permissionModes';
import { PLUGIN_MANIFEST as FX_MANIFEST } from '../../../../../../../packages/plugins/fx/src/manifest';
import { DEVIN_ACP_RUNTIME_DECLARATION } from '../../../../../../../packages/plugins/devin/src/agent/acp/runtimeDeclaration';
import { QWEN_APPROVAL_MODE_BY_PERMISSION_INTENT } from '../../../../../../../packages/plugins/qwen/src/agent/acp/approvalMode';
import { PLUGIN_MANIFEST as QWEN_MANIFEST } from '../../../../../../../packages/plugins/qwen/src/manifest';
import { createPublicAcpSession } from './createPublicAcpSession';

function readLockedOption(agents: readonly unknown[] | undefined) {
  const runtime = PluginAgentContributionV2Schema.parse(agents?.[0]).runtime;
  return runtime && 'readOnlyPermissionModeConfigOptionId' in runtime ? runtime.readOnlyPermissionModeConfigOptionId : undefined;
}

const AGENTS = {
  // The mode ids of Qwen Code 0.29.7 (packages/core/src/config/approval-mode.ts).
  qwen: { modes: ['default', 'plan', 'auto-edit', 'auto', 'yolo'], mapping: QWEN_APPROVAL_MODE_BY_PERMISSION_INTENT,
    lockedOption: readLockedOption(QWEN_MANIFEST.contributes.agents) },
  // Only the ids Devin's permission mapping proves.
  devin: { modes: ['ask', 'smart', 'bypass', 'plan'], mapping: DEVIN_ACP_RUNTIME_DECLARATION.definition.permissionModeMapping,
    lockedOption: undefined },
  // The mode ids of FX 0.0.14.
  fx: { modes: ['auto', 'ask', 'full-access'], mapping: FX_PERMISSION_MODE_MAPPING,
    lockedOption: readLockedOption(FX_MANIFEST.contributes.agents) },
} as const;

async function openAgent(dir: string, agentId: keyof typeof AGENTS, mode: string | null, permission: AgentPermissionIntentV1) {
  const agent = AGENTS[agentId];
  const modePath = join(dir, 'mode');
  const peer = writeAcpTestAgentScript({ dir, fileName: 'peer.mjs', source: `
    import { writeFileSync } from 'node:fs';
    import { createInterface } from 'node:readline';
    const modes = ${JSON.stringify(agent.modes)};
    let mode = modes[0];
    const save = () => writeFileSync(${JSON.stringify(modePath)}, mode);
    const options = () => [{ id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: mode,
      options: modes.map(value => ({ value, name: value })) }];
    save();
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method, params } = JSON.parse(line);
      if (id === undefined) continue;
      let result = {};
      if (method === 'initialize') result = { protocolVersion: 1, agentCapabilities: {} };
      else if (method === 'session/new') result = { sessionId: 'native', configOptions: options(),
        modes: { currentModeId: mode, availableModes: modes.map(value => ({ id: value, name: value })) } };
      else if (method === 'session/set_mode') { mode = params.modeId; save(); }
      else if (method === 'session/set_config_option') { mode = params.value; save(); result = { configOptions: options() }; }
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
    }
  ` });
  const signal = new AbortController().signal;
  const publications = createNativeAgentSessionPublications({ agentId, session: null, signal,
    isCurrent: () => true, supportsInFlightSteer: false });
  let time = 1;
  let configuration = { mode: { value: mode, updatedAtMs: time }, model: { value: null, updatedAtMs: time },
    permissionIntent: { value: permission, updatedAtMs: time }, options: {} };
  const session = await createPublicAcpSession({ kind: 'create', cwd: dir, sessionId: `host-${agentId}`, configuration }, {
    transport: { kind: 'stdio', executable: { kind: 'systemTool', id: 'peer' } },
    definition: { mcp: { policy: 'drop' }, permissionModeMapping: agent.mapping },
  }, {
    pluginId: `happier.agent.${agentId}`, agentId, signal, isCurrent: () => true,
    readOnlyPermissionModeConfigOptionId: agent.lockedOption,
    systemTools: { resolve: async () => ({ toolId: 'peer', launch: { kind: 'binary', executablePath: process.execPath, args: [peer] } }) },
    interactions: { async request() { throw new Error('Unexpected interaction'); } },
    media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
    models: publications.services.models, modes: publications.services.modes,
  });
  return {
    session,
    nativeMode: () => readFileSync(modePath, 'utf8'),
    async choose(change: Readonly<{ mode?: string | null; permission?: AgentPermissionIntentV1 }>) {
      time += 1;
      configuration = { ...configuration,
        ...(change.mode === undefined ? {} : { mode: { value: change.mode, updatedAtMs: time } }),
        ...(change.permission === undefined ? {} : { permissionIntent: { value: change.permission, updatedAtMs: time } }) };
      return await session.updateConfiguration!(configuration);
    },
    async chooseOption(value: string) {
      time += 1;
      return await session.updateConfiguration!({ ...configuration, options: { mode: { value, updatedAtMs: time } } });
    },
  };
}

describe('native approval levels sent as a Mode', () => {
  it.each([
    ['qwen', 'plan', ['auto-edit', 'auto', 'yolo']],
    ['devin', 'ask', ['smart', 'bypass']],
    ['fx', 'ask', ['full-access', 'auto']],
  ] as const)('keeps %s read only', async (agentId, readOnlyMode, approvalLevels) => {
    await withTempDir('approval-levels-', async dir => {
      const agent = await openAgent(dir, agentId, null, 'read-only');
      try {
        expect(agent.nativeMode()).toBe(readOnlyMode);
        for (const level of approvalLevels) {
          await agent.choose({ mode: level });
          expect({ level, native: agent.nativeMode() }).toEqual({ level, native: readOnlyMode });
        }
      } finally { await agent.session.dispose(); }
    });
  });

  it.each([
    ['qwen', 'auto', 'safe-yolo', 'plan'],
    ['devin', 'bypass', 'yolo', 'ask'],
    ['fx', 'full-access', 'yolo', 'ask'],
  ] as const)('runs %s in %s only while the permission mode allows it', async (agentId, level, permission, readOnlyMode) => {
    await withTempDir('approval-levels-', async dir => {
      const agent = await openAgent(dir, agentId, level, permission);
      try {
        expect(agent.nativeMode()).toBe(level);
        await agent.choose({ permission: 'read-only' });
        expect(agent.nativeMode()).toBe(readOnlyMode);
        await agent.choose({ permission });
        expect(agent.nativeMode()).toBe(level);
      } finally { await agent.session.dispose(); }
    });
  });

  it.each(['qwen', 'fx'] as const)('refuses the same choice sent as %s’s own option', async (agentId) => {
    await withTempDir('approval-levels-', async dir => {
      const agent = await openAgent(dir, agentId, null, 'read-only');
      try {
        const readOnlyMode = agent.nativeMode();
        await expect(agent.chooseOption(agentId === 'fx' ? 'full-access' : 'yolo')).resolves.toMatchObject({ status: 'rejected' });
        expect(agent.nativeMode()).toBe(readOnlyMode);
      } finally { await agent.session.dispose(); }
    });
  });
});
