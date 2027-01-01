import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseOrganizationPolicyV1 } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { createActionExecutor, formatQualifiedPluginActionId, PluginAgentContributionV2Schema } from '@happier-dev/protocol';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { buildConfiguredAcpAgentSelectionV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { AgentSessionConfigurationSnapshotV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';
import { executionRunPermissionIntentV1 } from '@happier-dev/protocol/actions/executionRunActionPermissionMode';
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
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { createPluginInvocationActionsService } from '@/plugins/runtime/invocation/services/actions';
import { createPluginActionCallerMaterializationFixture } from '@/plugins/runtime/invocation/services/actionCaller.testkit';
import { withTempDir } from '@/testkit/fs/tempDir';
import { FX_PERMISSION_MODE_MAPPING } from '../../../../../../../packages/plugins/fx/src/agent/acp/permissionModes';
import { PLUGIN_MANIFEST as FX_MANIFEST } from '../../../../../../../packages/plugins/fx/src/manifest';
import { createDroidAcpDefinition } from '../../../../../../../packages/plugins/droid/src/agent/runtime/factory';
import { AUGGIE_ACP_RUNTIME_DEFINITION } from '../../../../../../../packages/plugins/auggie/src/agent/acp/definition';
import { COPILOT_ACP_RUNTIME_DEFINITION } from '../../../../../../../packages/plugins/copilot/src/agent/acp/definition';
import { CURSOR_ACP_RUNTIME_DEFINITION } from '../../../../../../../packages/plugins/cursor/src/agent/acp/connection';
import { GROK_ACP_RUNTIME_DEFINITION } from '../../../../../../../packages/plugins/grok/src/agent/acp/definition';
import { KILO_ACP_RUNTIME_DEFINITION } from '../../../../../../../packages/plugins/kilo/src/agent/acp/definition';
import { OH_MY_PI_ACP_RUNTIME_DEFINITION } from '../../../../../../../packages/plugins/ohmypi/src/agent/runtime/engine';
import { KIRO_ACP_RUNTIME_DEFINITION } from '../../../../../../../packages/plugins/kiro/src/agent/acp/runtimeDefinition';
import { ANTIGRAVITY_PERMISSION_MODE_MAPPING } from '../../../../../../../packages/plugins/antigravity/src/agent/runtime/permissionModes';
import { CODEBUDDY_ACP_RUNTIME_DECLARATION } from '../../../../../../../packages/plugins/codebuddy/src/agent/acp/runtimeDeclaration';
import { DEVIN_ACP_RUNTIME_DECLARATION } from '../../../../../../../packages/plugins/devin/src/agent/acp/runtimeDeclaration';
import { GEMINI_ACP_RUNTIME_DEFINITION } from '../../../../../../../packages/plugins/gemini/src/agent/acp/definition';
import { KIMI_PERMISSION_MODE_MAPPING } from '../../../../../../../packages/plugins/kimi/src/agent/acp/permissionModes';
import { QWEN_ACP_RUNTIME_DEFINITION } from '../../../../../../../packages/plugins/qwen/src/agent/acp/definition';
import { QWEN_APPROVAL_MODE_BY_PERMISSION_INTENT } from '../../../../../../../packages/plugins/qwen/src/agent/acp/approvalMode';
import { PLUGIN_MANIFEST as QWEN_MANIFEST } from '../../../../../../../packages/plugins/qwen/src/manifest';
import { GOOSE_PERMISSION_MODE_MAPPING } from '@happier-dev/protocol/acp/catalog/registry/mapAcpRegistryAgentV1';
import { createPublicAcpExecutionRunConversation, createPublicAcpSession } from './createPublicAcpSession';

function readLockedOption(agents: readonly unknown[] | undefined) {
  const agent = PluginAgentContributionV2Schema.parse(agents?.[0]);
  const runtime = 'runtime' in agent ? agent.runtime : undefined;
  return runtime && 'readOnlyPermissionModeConfigOptionId' in runtime ? runtime.readOnlyPermissionModeConfigOptionId : undefined;
}

const readPermissionMapping = (definition: NonNullable<Parameters<typeof createPublicAcpSession>[1]['definition']>) =>
  definition.permissionModeMapping;

const AGENTS = {
  // The mode ids of Qwen Code 0.29.7 (packages/core/src/config/approval-mode.ts).
  qwen: { modes: ['default', 'plan', 'auto-edit', 'auto', 'yolo'], mapping: QWEN_APPROVAL_MODE_BY_PERMISSION_INTENT,
    planModeEntry: QWEN_ACP_RUNTIME_DEFINITION.planModeEntry, lockedOption: readLockedOption(QWEN_MANIFEST.contributes.agents) },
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
  unmappedCustomAcp: { modes: ['auto', 'approve'], mapping: undefined, lockedOption: undefined },
  customAcp: { modes: ['auto', 'approve', 'smart_approve', 'chat'], mapping: GOOSE_PERMISSION_MODE_MAPPING, lockedOption: undefined },
  // CodeBuddy opened with a person's own `bypassPermissions`.
  codebuddy: { modes: ['bypassPermissions', 'default', 'acceptEdits', 'auto', 'dontAsk', 'plan'],
    mapping: CODEBUDDY_ACP_RUNTIME_DECLARATION.definition.permissionModeMapping,
    workspaceAskModeId: CODEBUDDY_ACP_RUNTIME_DECLARATION.definition.workspaceAskModeId, lockedOption: undefined },
  gemini: { modes: ['yolo', 'default', 'autoEdit', 'plan'], mapping: GEMINI_ACP_RUNTIME_DEFINITION.permissionModeMapping, lockedOption: undefined },
  kimi: { modes: ['auto', 'default', 'yolo'], mapping: KIMI_PERMISSION_MODE_MAPPING, lockedOption: undefined },
  // The mode ids of agy 1.5.18, opened in one that accepts edits.
  antigravity: { modes: ['accept-edits', 'default', 'plan'], mapping: ANTIGRAVITY_PERMISSION_MODE_MAPPING, lockedOption: undefined },
  auggie: { modes: ['auto', 'yolo'], mapping: readPermissionMapping(AUGGIE_ACP_RUNTIME_DEFINITION), lockedOption: undefined },
  copilot: { modes: ['auto', 'yolo'], mapping: readPermissionMapping(COPILOT_ACP_RUNTIME_DEFINITION), lockedOption: undefined },
  cursor: { modes: ['auto', 'yolo'], mapping: readPermissionMapping(CURSOR_ACP_RUNTIME_DEFINITION), lockedOption: undefined },
  grok: { modes: ['auto', 'yolo'], mapping: readPermissionMapping(GROK_ACP_RUNTIME_DEFINITION), lockedOption: undefined },
  kilo: { modes: ['auto', 'yolo'], mapping: readPermissionMapping(KILO_ACP_RUNTIME_DEFINITION), lockedOption: undefined },
  ohMyPi: { modes: ['auto', 'yolo'], mapping: readPermissionMapping(OH_MY_PI_ACP_RUNTIME_DEFINITION), lockedOption: undefined },
  kiro: { modes: ['auto', 'yolo'], mapping: readPermissionMapping(KIRO_ACP_RUNTIME_DEFINITION), lockedOption: undefined },
} as const;

function prepareAgent(dir: string, agentId: keyof typeof AGENTS, mode: string | null, permission: AgentPermissionIntentV1,
  native: Readonly<{ modes?: readonly string[]; resume?: boolean; workspaceWrites?: 'ask'; workflowTriggerAsk?: true; savedConfiguration?: string }> = {}) {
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
  const time = 1;
  const configuration = native.savedConfiguration
    ? AgentSessionConfigurationSnapshotV1Schema.parse(JSON.parse(readFileSync(native.savedConfiguration, 'utf8')))
    : { mode: { value: mode, updatedAtMs: time }, model: { value: null, updatedAtMs: time },
    permissionIntent: { value: permission, updatedAtMs: time }, options: {},
    ...(native.workspaceWrites ? { workspaceWrites: native.workspaceWrites } : {}) };
  const options = {
    transport: { kind: 'stdio', executable: { kind: 'systemTool', id: 'peer' } },
    definition: { mcp: { policy: 'drop' },
      ...('planModeEntry' in agent ? { planModeEntry: agent.planModeEntry } : {}),
      ...('workspaceAskModeId' in agent ? { workspaceAskModeId: agent.workspaceAskModeId } : {}), ...('flag' in agent
      ? { permissionModeArgv: { flag: agent.flag, map: agent.mapping } } : { permissionModeMapping: agent.mapping }) },
  } satisfies Parameters<typeof createPublicAcpSession>[1];
  const dependencies: Parameters<typeof createPublicAcpSession>[2] = {
    pluginId: `happier.agent.${agentId}`, agentId, signal, isCurrent: () => true,
    readOnlyPermissionModeConfigOptionId: agent.lockedOption,
    ...(native.workflowTriggerAsk ? { workflowTriggerAsk: native.workflowTriggerAsk } : {}),
    systemTools: { resolve: async () => ({ toolId: 'peer', launch: { kind: 'binary', executablePath: process.execPath, args: [peer] } }) },
    interactions: { async request() { throw new Error('Unexpected interaction'); } },
    media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
    models: publications.services.models,
    modes: { ...publications.services.modes, bind: source => { modeSource = source; return publications.services.modes.bind(source); } },
  };
  return { options, dependencies, configuration, modePath, readModeSource: () => modeSource };
}

async function openAgent(...args: Parameters<typeof prepareAgent>) {
  const [dir, agentId, , , native] = args;
  const { options, dependencies, modePath, readModeSource, ...fixture } = prepareAgent(...args);
  let configuration = fixture.configuration;
  let time = 1;
  const session = await createPublicAcpSession({
    ...(native?.resume ? { kind: 'resume', providerSessionId: 'native' } : { kind: 'create' }),
    cwd: dir, sessionId: `host-${agentId}`, configuration,
  }, options, dependencies);
  return {
    session,
    offeredModes: () => readModeSource()?.read().modes?.map(offered => offered.id),
    reportedMode: () => readModeSource()?.read().currentModeId,
    nativeMode: () => readFileSync(modePath, 'utf8'),
    saveConfiguration: (path: string) => writeFileSync(path, JSON.stringify(configuration)),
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

  it.each([
    ['antigravity', 'default'],
    ['auggie', 'auto'],
    ['codebuddy', 'default'],
    ['copilot', 'auto'],
    ['cursor', 'auto'],
    ['customAcp', 'approve'],
    ['devin', 'ask'],
    ['droid', 'normal'],
    ['fx', 'ask'],
    ['gemini', 'default'],
    ['grok', 'auto'],
    ['kilo', 'auto'],
    ['kimi', 'default'],
    ['kiro', 'auto'],
    ['ohMyPi', 'auto'],
    ['qwen', 'default'],
  ] as const)('opens %s under its Role workspace policy', async (agentId, askingMode) => {
    await withTempDir('approval-levels-', async dir => {
      const agent = await openAgent(dir, agentId, null, 'default', { workspaceWrites: 'ask' });
      try {
        expect(agent.nativeMode()).toBe(askingMode);
      } finally { await agent.session.dispose(); }
    });
  });

  it.each(['unmappedCustomAcp', 'auggie', 'copilot', 'cursor', 'grok', 'kilo', 'kiro', 'ohMyPi'] as const)(
    'refuses %s with no asking mode only when the trigger asks', async agentId => {
    await withTempDir('approval-levels-trigger-', async dir => {
      const role = await openAgent(dir, agentId, null, 'default', { workspaceWrites: 'ask' });
      await role.session.dispose();
      const refusedDirectory = join(dir, 'refused');
      mkdirSync(refusedDirectory);
      const started = await openAgent(refusedDirectory, agentId, null, 'default', {
        workspaceWrites: 'ask', workflowTriggerAsk: true,
      }).then(async agent => {
        await agent.session.dispose();
        return null;
      }, (error: unknown) => error);
      expect(started).toMatchObject({ code: 'acp_permission_intent_unsupported' });
      expect(existsSync(join(refusedDirectory, 'mode'))).toBe(false);
    });
  });

  it('refuses execution.run.start for an ACP Agent with no asking mode only when the trigger asks', async () => {
    await withTempDir('approval-levels-run-', async dir => {
      const selection = buildConfiguredAcpAgentSelectionV1('no-ask');
      const action = createActionExecutor({
        executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'machine-1' }),
        executionRunStart: async (_sessionId, request, context) => {
          const fixture = prepareAgent(request.cwd!, 'unmappedCustomAcp', null, 'default', {
            ...(request.workspaceWrites === 'ask' ? { workspaceWrites: 'ask' } : {}),
            ...(context?.workflowTriggerAsk ? { workflowTriggerAsk: true } : {}),
          });
          try {
            const run = await createPublicAcpExecutionRunConversation({
              kind: 'create', cwd: request.cwd!, runId: 'runtime-run', profile: { pluginId: 'happier.test', localId: 'run' },
              input: { text: 'Read the notes.' }, configuration: fixture.configuration,
            }, fixture.options, fixture.dependencies);
            await run.dispose();
            return { runId: 'runtime-run', callId: 'native-call', sidechainId: 'native-sidechain' };
          } catch (error) {
            if (!(error instanceof Error) || !('code' in error) || typeof error.code !== 'string') throw error;
            throw createActionExecuteFailureError({ ok: false, errorCode: error.code, error: error.message });
          }
        },
      });
      const start = (workflowTriggerAsk?: true) => action.execute('execution.run.start', {
        backendTarget: selection.agentTarget, cwd: dir, sessionId: null, intent: 'agent', instructions: 'Read the notes.',
        permissionMode: 'default', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
      }, { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
        executionRunTargetMachineId: 'machine-1', ...(workflowTriggerAsk ? { workflowTriggerAsk } : {}) });

      await expect(start(true)).resolves.toMatchObject({ ok: false, errorCode: 'acp_permission_intent_unsupported' });
      expect(existsSync(join(dir, 'mode'))).toBe(false);
      await expect(start()).resolves.toMatchObject({ ok: true });
      expect(readFileSync(join(dir, 'mode'), 'utf8')).toBe('auto');
    });
  });

  it.each([
    { agentId: 'qwen', permission: 'yolo', triggerAsks: true, mode: 'default' },
    { agentId: 'qwen', permission: 'safe-yolo', triggerAsks: true, mode: 'default' },
    { agentId: 'fx', permission: 'default', triggerAsks: true, mode: 'ask' },
    { agentId: 'qwen', permission: 'yolo', triggerAsks: false, mode: 'yolo' },
  ] as const)('opens $agentId in $mode after approving a plugin Run ($permission, trigger Ask: $triggerAsks)', async sample => {
    await withTempDir('approval-levels-plugin-run-', async dir => {
      let request: ApprovalRequestV2 | undefined;
      const selection = buildConfiguredAcpAgentSelectionV1('peer');
      const executor = createActionExecutor({
        readActionsSettings: () => normalizeActionsSettingsV1({
          v: 1, actions: { 'execution.run.start': { approvalRequiredSurfaces: ['plugin'] } },
        }),
        approvalsCreate: async ({ request: stored }) => {
          request = ApprovalRequestV2Schema.parse(stored);
          return { artifactId: 'run-approval' };
        },
        approvalsGet: async () => request ?? null,
        approvalsUpdate: async ({ request: updated }) => { request = ApprovalRequestV2Schema.parse(updated); return { ok: true }; },
        isApprovalExecutionOriginCurrent: async () => true,
        executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'machine-1' }),
        executionRunStart: async (_sessionId, start, options) => {
          const fixture = prepareAgent(dir, sample.agentId, null, executionRunPermissionIntentV1(start.permissionMode), {
            ...(options?.workspaceWrites === 'ask' ? { workspaceWrites: 'ask' } : {}),
            ...(options?.workflowTriggerAsk ? { workflowTriggerAsk: true } : {}),
          });
          const run = await createPublicAcpExecutionRunConversation({
            kind: 'create', cwd: dir, runId: 'runtime-run', profile: { pluginId: 'happier.test', localId: 'run' },
            input: { text: 'Read the notes.' }, configuration: fixture.configuration,
          }, fixture.options, fixture.dependencies);
          await run.dispose();
          return { runId: 'runtime-run', callId: 'native-call', sidechainId: 'native-sidechain' };
        },
      });
      const source = buildWorkflowActionContext({ runId: 'trigger-run',
        origin: { kind: 'direct', ...(sample.triggerAsks ? { triggerAsks: true } : {}),
          originSessionId: 'requester-session', authenticatedStarterV1: {
            requestRef: 'requester-intent', requester: { serverId: 'home', accountId: 'requester' },
          } },
        authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'yolo' },
      });
      const parent = { pluginId: 'acme.plugin', localId: 'open' };
      const plugin = createPluginInvocationActionsService({
        seed: { plugin: { id: parent.pluginId, version: '1.0.0' }, occurrenceId: 'plugin-occurrence', surface: 'agent',
          requestId: 'plugin-start-request', contribution: { id: parent.localId, qualifiedId: formatQualifiedPluginActionId(parent) },
          sourceCustody: { kind: 'development', registeredRootId: 'plugin-root' },
          resolveCurrentPluginMaterializationRef: createPluginActionCallerMaterializationFixture(parent.pluginId).resolveCurrentPluginMaterializationRef,
          initiatingActionCaller: source.actionCaller, session: { id: 'requester-session' },
          approvalContext: { ...source, serverId: 'home', runtimeAccountId: 'requester', defaultSessionMachineId: 'machine-1' },
          signal: new AbortController().signal, isOccurrenceCurrent: () => true },
        actionExecutor: executor, invokeContributedAction: async () => { throw new Error('Unexpected contributed dispatch'); },
      });
      const held = await plugin.execute('execution.run.start', {
        backendTarget: selection.agentTarget, cwd: dir, sessionId: 'requester-session', intent: 'agent', instructions: 'Read the notes.',
        permissionMode: sample.permission, retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
      });
      expect(held, JSON.stringify(held)).toMatchObject({ kind: 'approval_request_created', artifactId: 'run-approval' });
      expect(existsSync(join(dir, 'mode'))).toBe(false);
      await expect(executor.execute('approval.request.decide', { artifactId: 'run-approval', decision: 'approve' },
        { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home', runtimeAccountId: 'requester' }))
        .resolves.toMatchObject({ ok: true });
      expect(request?.execution, JSON.stringify(request?.execution)).toMatchObject({ ok: true });
      expect(readFileSync(join(dir, 'mode'), 'utf8')).toBe(sample.mode);
    });
  });

  it('refuses a declared mode the ACP Agent did not offer, and keeps the Role fallback', async () => {
    await withTempDir('approval-levels-offered-', async dir => {
      const role = await openAgent(dir, 'customAcp', null, 'default', { modes: ['auto'], workspaceWrites: 'ask' });
      try { expect(role.nativeMode()).toBe('auto'); } finally { await role.session.dispose(); }
      await expect(openAgent(dir, 'customAcp', null, 'default', {
        modes: ['auto'], workspaceWrites: 'ask', workflowTriggerAsk: true,
      }).then(async agent => { await agent.session.dispose(); })).rejects.toMatchObject({
        code: 'acp_permission_intent_unsupported',
      });
    });
  });

  it.each([['customAcp', 'approve'], ['fx', 'ask']] as const)(
    'opens %s in its declared asking mode when the trigger asks', async (agentId, askingMode) => {
    await withTempDir('approval-levels-trigger-', async dir => {
      const agent = await openAgent(dir, agentId, null, 'default', { workspaceWrites: 'ask', workflowTriggerAsk: true });
      try {
        expect(agent.nativeMode()).toBe(askingMode);
      } finally { await agent.session.dispose(); }
    });
  });

  it('keeps the asking mode when the same Session receives a freer native choice', async () => {
    await withTempDir('approval-levels-followup-', async dir => {
      const agent = await openAgent(dir, 'qwen', null, 'default', { workspaceWrites: 'ask' });
      try {
        await agent.choose({ permission: 'yolo' });
        expect(agent.nativeMode()).toBe('default');
      } finally { await agent.session.dispose(); }
    });
  });

  it('keeps the owner’s raised mode on an ordinary reopen after trigger Ask', async () => {
    await withTempDir('approval-levels-trigger-reopen-', async dir => {
      const savedConfiguration = join(dir, 'saved-configuration.json');
      const started = await openAgent(dir, 'qwen', null, 'default', { workspaceWrites: 'ask', workflowTriggerAsk: true });
      try {
        expect(started.nativeMode()).toBe('default');
      } finally { await started.session.dispose(); }

      const modes = ['auto', 'default', 'plan', 'auto-edit', 'yolo'];
      const raised = await openAgent(dir, 'qwen', null, 'yolo', { modes, resume: true, workflowTriggerAsk: true });
      try {
        expect(raised.nativeMode()).toBe('yolo');
        raised.saveConfiguration(savedConfiguration);
      } finally { await raised.session.dispose(); }

      const reopened = await openAgent(dir, 'qwen', null, 'yolo', {
        modes, savedConfiguration, resume: true, workflowTriggerAsk: true,
      });
      try { expect(reopened.nativeMode()).toBe('yolo'); }
      finally { await reopened.session.dispose(); }
    });
  });

  it('reapplies the asking mode when reopening saved ACP configuration', async () => {
    await withTempDir('approval-levels-reopen-', async dir => {
      const savedConfiguration = join(dir, 'saved-configuration.json');
      const started = await openAgent(dir, 'qwen', null, 'default', { workspaceWrites: 'ask' });
      try {
        started.saveConfiguration(savedConfiguration);
      } finally { await started.session.dispose(); }

      const reopened = await openAgent(dir, 'qwen', null, 'yolo', {
        modes: ['auto', 'default', 'plan', 'auto-edit', 'yolo'], savedConfiguration, resume: true,
      });
      try {
        expect(reopened.nativeMode()).toBe('default');
      } finally { await reopened.session.dispose(); }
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
    ['fx', 'ask'],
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
