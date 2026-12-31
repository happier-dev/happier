import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseOrganizationPolicyV1 } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { PluginAgentContributionV2Schema } from '@happier-dev/protocol';
import type { AgentPermissionIntentV1 } from '@happier-dev/protocol/runtime/permissionIntentV1';
import { afterEach, describe, expect, it } from 'vitest';

import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createNativeAgentSessionPublications } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionPublications';
import { createPermissionModeQueueState } from '@/agent/runtime/createPermissionModeQueueState';
import { runSessionLoopLifecycle } from '@/agent/runtime/session/loop/lifecycle';
import { createLifecycleParams, createMetadata } from '@/agent/runtime/session/loop/lifecycle.testkit';
import type { SessionProviderInputConsumer } from '@/api/session/sessionClientPort';
import type { UserMessage } from '@/api/types';
import { configuration } from '@/configuration';
import { withTempDir } from '@/testkit/fs/tempDir';
import { FX_PERMISSION_MODE_MAPPING } from '../../../../../../../packages/plugins/fx/src/agent/acp/permissionModes';
import { PLUGIN_MANIFEST as FX_MANIFEST } from '../../../../../../../packages/plugins/fx/src/manifest';
import { createDroidAcpDefinition } from '../../../../../../../packages/plugins/droid/src/agent/runtime/factory';
import { ANTIGRAVITY_PERMISSION_MODE_MAPPING } from '../../../../../../../packages/plugins/antigravity/src/agent/runtime/permissionModes';
import { CODEBUDDY_ACP_RUNTIME_DECLARATION } from '../../../../../../../packages/plugins/codebuddy/src/agent/acp/runtimeDeclaration';
import { DEVIN_ACP_RUNTIME_DECLARATION } from '../../../../../../../packages/plugins/devin/src/agent/acp/runtimeDeclaration';
import { QWEN_APPROVAL_MODE_BY_PERMISSION_INTENT } from '../../../../../../../packages/plugins/qwen/src/agent/acp/approvalMode';
import { PLUGIN_MANIFEST as QWEN_MANIFEST } from '../../../../../../../packages/plugins/qwen/src/manifest';
import { GOOSE_PERMISSION_MODE_MAPPING } from '@happier-dev/protocol/acp/catalog/registry/mapAcpRegistryAgentV1';
import { createPublicAcpSession } from './createPublicAcpSession';

function readLockedOption(agents: readonly unknown[] | undefined) {
  const agent = PluginAgentContributionV2Schema.parse(agents?.[0]);
  const runtime = 'runtime' in agent ? agent.runtime : undefined;
  return runtime && 'readOnlyPermissionModeConfigOptionId' in runtime ? runtime.readOnlyPermissionModeConfigOptionId : undefined;
}

const AGENTS = {
  // The mode ids of Qwen Code 0.29.7 (packages/core/src/config/approval-mode.ts).
  qwen: { modes: ['default', 'plan', 'auto-edit', 'auto', 'yolo'], mapping: QWEN_APPROVAL_MODE_BY_PERMISSION_INTENT,
    lockedOption: readLockedOption(QWEN_MANIFEST.contributes.agents) },
  // Only the ids Devin's permission mapping proves.
  devin: { modes: ['ask', 'smart', 'bypass', 'plan'], mapping: DEVIN_ACP_RUNTIME_DECLARATION.definition.permissionModeMapping,
    lockedOption: undefined },
  // The mode ids of Droid 1.40.0.
  droid: { modes: ['normal', 'spec', 'auto-low', 'auto-medium', 'auto-high'], mapping: createDroidAcpDefinition().permissionModeMapping,
    lockedOption: undefined },
  // The mode ids of FX 0.0.21, which takes the first one as a start argument.
  fx: { modes: ['auto', 'ask', 'full-access'], mapping: FX_PERMISSION_MODE_MAPPING, flag: '--permission-mode',
    lockedOption: readLockedOption(FX_MANIFEST.contributes.agents) },
  // Goose 1.54.0 from the registry. It opens in `auto` when the person set nothing.
  customAcp: { modes: ['auto', 'approve', 'smart_approve', 'chat'], mapping: GOOSE_PERMISSION_MODE_MAPPING, lockedOption: undefined },
  // CodeBuddy opened with a person's own `bypassPermissions`.
  codebuddy: { modes: ['bypassPermissions', 'default', 'acceptEdits', 'auto', 'dontAsk', 'plan'],
    mapping: CODEBUDDY_ACP_RUNTIME_DECLARATION.definition.permissionModeMapping, lockedOption: undefined },
  // The mode ids of agy 1.5.18, opened in one that accepts edits.
  antigravity: { modes: ['accept-edits', 'default', 'plan'], mapping: ANTIGRAVITY_PERMISSION_MODE_MAPPING, lockedOption: undefined },
} as const;

async function openAgent(dir: string, agentId: keyof typeof AGENTS, mode: string | null, permission: AgentPermissionIntentV1,
  native: Readonly<{ modes?: readonly string[]; resume?: boolean; workspaceWrites?: 'ask' }> = {}) {
  const agent = { ...AGENTS[agentId], ...native };
  const modePath = join(dir, 'mode');
  const peer = writeAcpTestAgentScript({ dir, fileName: 'peer.mjs', source: `
    import { writeFileSync } from 'node:fs';
    import { createInterface } from 'node:readline';
    const modes = ${JSON.stringify(agent.modes)};
    const flag = process.argv.indexOf('--permission-mode');
    let mode = flag < 0 ? modes[0] : process.argv[flag + 1];
    const save = () => writeFileSync(${JSON.stringify(modePath)}, mode);
    const options = () => [{ id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: mode,
      options: modes.map(value => ({ value, name: value })) }];
    save();
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method, params } = JSON.parse(line);
      if (id === undefined) continue;
      let result = {};
      if (method === 'initialize') result = { protocolVersion: 1, agentCapabilities: { loadSession: true } };
      else if (method === 'session/new' || method === 'session/load') result = { sessionId: 'native', configOptions: options(),
        modes: { currentModeId: mode, availableModes: modes.map(value => ({ id: value, name: value })) } };
      else if (method === 'session/set_mode') { mode = params.modeId; save(); }
      else if (method === 'session/set_config_option') { mode = params.value; save(); result = { configOptions: options() }; }
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
    }
  ` });
  const signal = new AbortController().signal;
  const publications = createNativeAgentSessionPublications({ agentId, session: null, signal,
    isCurrent: () => true, supportsInFlightSteer: false });
  let modeSource: Parameters<typeof publications.services.modes.bind>[0] | undefined;
  let time = 1;
  let configuration = { mode: { value: mode, updatedAtMs: time }, model: { value: null, updatedAtMs: time },
    permissionIntent: { value: permission, updatedAtMs: time }, options: {},
    ...(native.workspaceWrites ? { workspaceWrites: native.workspaceWrites } : {}) };
  const session = await createPublicAcpSession({ ...(native.resume ? { kind: 'resume', providerSessionId: 'native' } : { kind: 'create' }), cwd: dir, sessionId: `host-${agentId}`, configuration }, {
    transport: { kind: 'stdio', executable: { kind: 'systemTool', id: 'peer' } },
    definition: { mcp: { policy: 'drop' }, ...('flag' in agent
      ? { permissionModeArgv: { flag: agent.flag, map: agent.mapping } } : { permissionModeMapping: agent.mapping }) },
  }, {
    pluginId: `happier.agent.${agentId}`, agentId, signal, isCurrent: () => true,
    readOnlyPermissionModeConfigOptionId: agent.lockedOption,
    systemTools: { resolve: async () => ({ toolId: 'peer', launch: { kind: 'binary', executablePath: process.execPath, args: [peer] } }) },
    interactions: { async request() { throw new Error('Unexpected interaction'); } },
    media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
    models: publications.services.models,
    modes: { ...publications.services.modes, bind: source => { modeSource = source; return publications.services.modes.bind(source); } },
  });
  return {
    session,
    offeredModes: () => modeSource?.read().modes?.map(offered => offered.id),
    reportedMode: () => modeSource?.read().currentModeId,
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

describe('the native mode under Default', () => {
  it.each([
    ['customAcp', 'auto', 'approve', {}],
    ['codebuddy', 'bypassPermissions', 'dontAsk', {}],
    ['devin', 'bypass', 'ask', { modes: ['bypass', 'smart', 'ask'] }],
    ['antigravity', 'accept-edits', 'default', {}],
  ] as const)('opens and resumes %s in its own mode and restores it after Read only', async (agentId, ownMode, readOnlyMode, native) => {
    await withTempDir('approval-levels-', async dir => {
      for (const resume of [false, true]) {
        const agent = await openAgent(dir, agentId, null, 'default', { ...native, resume });
        try {
          expect(agent.nativeMode()).toBe(ownMode);
          await expect(agent.choose({ permission: 'read-only' })).resolves.toMatchObject({ status: 'applied' });
          expect(agent.nativeMode()).toBe(readOnlyMode);
          await expect(agent.choose({ permission: 'default' })).resolves.toMatchObject({ status: 'applied' });
          expect(agent.nativeMode()).toBe(ownMode);
        } finally { await agent.session.dispose(); }
      }
    });
  });

  it.each(['devin', 'antigravity'] as const)('starts a %s that offers no known asking mode in its own', async (agentId) => {
    await withTempDir('approval-levels-', async dir => {
      const agent = await openAgent(dir, agentId, null, 'default', { modes: ['normal', 'renamed'] });
      try {
        expect(agent.nativeMode()).toBe('normal');
        await agent.choose({ mode: 'renamed' });
        await agent.choose({ mode: null });
        expect(agent.nativeMode()).toBe('normal');
      } finally { await agent.session.dispose(); }
    });
  });

  it('offers only the modes of a registry Agent that are no approval level', async () => {
    await withTempDir('approval-levels-', async dir => {
      const agent = await openAgent(dir, 'customAcp', 'auto', 'default');
      try {
        expect(agent.nativeMode()).toBe('auto');
        expect(agent.offeredModes()).toEqual(['chat']);
        // The level belongs to the permission mode, so Mode reports none of its own.
        expect(agent.reportedMode()).toBe('default');
        await agent.choose({ mode: 'chat' });
        expect(agent.nativeMode()).toBe('chat');
        expect(agent.reportedMode()).toBe('chat');
      } finally { await agent.session.dispose(); }
    });
  });
});

describe('native approval levels sent as a Mode', () => {
  it.each([
    ['qwen', 'plan', ['auto-edit', 'auto', 'yolo']],
    ['devin', 'ask', ['smart', 'bypass']],
    ['droid', 'normal', ['auto-low', 'auto-medium', 'auto-high']],
    ['fx', 'ask', ['full-access', 'auto']],
    ['customAcp', 'approve', ['auto', 'smart_approve']],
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
    ['droid', 'auto-medium', 'yolo', 'normal'],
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

  it('restarts FX for permission changes and restores its fresh mode under Default', async () => {
    await withTempDir('approval-levels-', async dir => {
      const agent = await openAgent(dir, 'fx', 'full-access', 'yolo');
      try {
        expect(agent.nativeMode()).toBe('full-access');
        await expect(agent.choose({ permission: 'read-only' })).resolves.toMatchObject({ status: 'unsupported' });
      } finally { await agent.session.dispose(); }
      const reopened = await openAgent(dir, 'fx', 'full-access', 'read-only', { resume: true });
      try {
        expect(reopened.nativeMode()).toBe('ask');
        await expect(reopened.choose({ permission: 'default' })).resolves.toMatchObject({
          status: 'unsupported', diagnostic: { code: 'acp_permission_intent_update_requires_provider_restart' },
        });
        expect(reopened.nativeMode()).toBe('ask');
      } finally { await reopened.session.dispose(); }
      const restored = await openAgent(dir, 'fx', 'full-access', 'default', { resume: true });
      try { expect(restored.nativeMode()).toBe('auto'); } finally { await restored.session.dispose(); }
    });
  });

  it.each([
    ['devin', 'ask'],
    ['fx', 'auto'],
  ] as const)('keeps %s below Full access while its Role asks before changes', async (agentId, askingMode) => {
    await withTempDir('approval-levels-', async dir => {
      for (const resume of [false, true]) {
        const agent = await openAgent(dir, agentId, null, 'yolo', { workspaceWrites: 'ask', resume });
        try {
          expect(agent.nativeMode()).toBe(askingMode);
          // Each message repeats the Session's permission and the Role's limit.
          for (let message = 0; message < 2; message += 1) {
            await expect(agent.choose({ permission: 'yolo' })).resolves.toMatchObject({ status: 'applied' });
            expect(agent.nativeMode()).toBe(askingMode);
          }
        } finally { await agent.session.dispose(); }
      }
    });
  });

  it.each(['qwen', 'fx', 'customAcp'] as const)('refuses the same choice sent as %s’s own option', async (agentId) => {
    await withTempDir('approval-levels-', async dir => {
      const agent = await openAgent(dir, agentId, null, 'read-only');
      try {
        const readOnlyMode = agent.nativeMode();
        await expect(agent.chooseOption(AGENTS[agentId].modes.find(id => id !== readOnlyMode)!)).resolves.toMatchObject({ status: 'rejected' });
        expect(agent.nativeMode()).toBe(readOnlyMode);
      } finally { await agent.session.dispose(); }
    });
  });
});

describe('the Mode and options a message carries', () => {
  const originalPolicy = configuration.organizationPolicy;
  afterEach(() => { Object.defineProperty(configuration, 'organizationPolicy', { value: originalPolicy }); });

  const owner = { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'guest', sessionRelationship: 'owner' } as const;
  const choose = (localId: string, meta: Record<string, unknown>, receipt: UserMessage['inputAdmissionReceipt'] = owner): UserMessage => ({
    role: 'user', localId, content: { type: 'text', text: localId }, inputAdmissionReceipt: receipt,
    ...(receipt?.callerInputConstraints ? { callerInputConstraints: receipt.callerInputConstraints } : {}),
    meta: { permissionMode: 'default', ...meta },
  });
  const mode = (modeId: string, updatedAt: number) => ({ sessionModeOverrideV1: { v: 1, modeId, updatedAt } });
  const option = (value: string, updatedAt: number) => ({
    sessionConfigOptionOverridesV1: { v: 1, updatedAt, overrides: { mode: { value, updatedAt } } },
  });

  /** The Session runs on another person's computer, so its runner reads no owner facts unless `readsOwnerFacts`. */
  async function run(agentId: keyof typeof AGENTS, readsOwnerFacts: boolean,
    steps: (session: Readonly<{ send: (message: UserMessage) => Promise<string> }>) => Promise<void>) {
    await withTempDir('message-choices-', async dir => {
      const agent = await openAgent(dir, agentId, null, 'default');
      let receive: SessionProviderInputConsumer | undefined;
      let ran = false;
      const params = createLifecycleParams({ runPermissionModePromptLoopFn: async loop => {
        const sync = loop.createOverrideSynchronizer(() => true, () => true, () => {});
        await steps({ send: async message => {
          if (!receive) throw new Error('missing transport');
          receive(message);
          sync.syncFromMetadata();
          await sync.flushPendingAfterStart();
          return agent.nativeMode();
        } });
        ran = true;
      } });
      const session = Object.assign(params.session, { hasOwnerMetadataAuthority: () => readsOwnerFacts,
        getMetadataSnapshot: () => createMetadata(), onUserMessage: (consumer: SessionProviderInputConsumer) => { receive = consumer; } });
      const permissionModeState = createPermissionModeQueueState({ session, agentTargetKey: `agent:happier.agent.${agentId}/${agentId}`,
        initialPermissionMode: 'default' });
      try {
        await runSessionLoopLifecycle({ ...params, session, permissionModeState, hookRuntime: { ...params.hookRuntime,
          updateSessionRuntimeConfig: async (change: Parameters<typeof params.hookRuntime.updateSessionRuntimeConfig>[0]) => {
            if (change.modeId !== undefined) await agent.choose({ mode: change.modeId });
            if (change.configOption) {
              const outcome = await agent.chooseOption(String(change.configOption.value));
              if (outcome.status !== 'applied') return { status: 'unsupported', reason: 'locked' };
            }
            return { status: 'applied' };
          } } });
        expect(ran).toBe(true);
      } finally { await agent.session.dispose(); }
    });
  }

  it.each([['qwen', 'default', 'yolo'], ['fx', 'auto', 'full-access']] as const)(
    'keeps %s within the permission limit of the computer', async (agentId, allowed, level) => {
      Object.defineProperty(configuration, 'organizationPolicy', { value: parseOrganizationPolicyV1(JSON.stringify({
        schemaVersion: 3, organization: 'Example', limits: { permissionCeiling: 'default' } })) });
      await run(agentId, false, async ({ send }) => {
        const before = await send(choose('nothing chosen', {}));
        expect(await send(choose('as Mode', mode(level, 10)))).toBe(before);
        expect(await send(choose('as option', option(level, 20)))).toBe(before);
        expect(allowed).toBe(before);
        if (agentId === 'qwen') expect(await send(choose('a real Mode', mode('plan', 30)))).toBe('plan');
      });
    });

  it('applies the newest choice, whatever the order its messages arrive in', async () => {
    await run('qwen', false, async ({ send }) => {
      expect(await send(choose('plan', mode('plan', 30)))).toBe('plan');
      expect(await send(choose('sent earlier, delivered later', mode('', 20)))).toBe('plan');
      expect(await send(choose('carries no choice', {}))).toBe('plan');
    });
    await run('devin', false, async ({ send }) => {
      // Devin's own `mode` option mirrors the permission mode, so only a Mode choice reaches it.
      expect(await send(choose('option', option('plan', 30)))).toBe('ask');
      expect(await send(choose('Mode', mode('plan', 40)))).toBe('plan');
      expect(await send(choose('older Mode', mode('ask', 20)))).toBe('plan');
    });
  });

  it('takes choices only from the Session\'s own person, and only where the runner reads no owner facts', async () => {
    await run('qwen', false, async ({ send }) => {
      const before = await send(choose('nothing chosen', {}));
      expect(await send(choose('collaborator', mode('plan', 10), { ...owner, actorAccountId: 'other', sessionRelationship: 'sharedEditor' }))).toBe(before);
      expect(await send(choose('token or embed', mode('plan', 20), { ...owner, callerInputConstraints: { models: null, permissionModes: ['default'] } }))).toBe(before);
    });
    await run('qwen', true, async ({ send }) => {
      const before = await send(choose('nothing chosen', {}));
      expect(await send(choose('owner facts decide', mode('plan', 10)))).toBe(before);
    });
  });
});
