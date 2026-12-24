import { expect, it, vi } from 'vitest';
import type { AgentSessionProviderBinding, AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { ProviderConnectionIdSchema, ProviderModelDescriptorV1Schema } from '@happier-dev/protocol';
import {
  createSessionOwnerMetadataV1,
  projectSessionObservedControlsV1,
  projectSessionOwnerCompatibilityViewV1,
  projectSessionSharedMetadataV1,
} from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import { createSessionRuntimeModelsPublisher } from '../../../../../../../../apps/cli/src/agent/runtime/controls/sessionRuntimeModelsPublisher.js';
import { createNativeAgentSessionOperations } from '../../../../../../../../apps/cli/src/agent/runtime/registry/engineRegistry/nativeAgentSession.js';
import { createExternalContributionFixtures } from '../../../../../../../../apps/cli/src/agent/runtime/registry/engineRegistry/nativeAgentSession.composed.testkit.js';
import { createNativeAgentSessionPublications } from '../../../../../../../../apps/cli/src/agent/runtime/registry/engineRegistry/nativeAgentSessionPublications.js';
import { projectAgentSessionConfigurationFromMetadataSnapshot } from '../../../../../../../../apps/cli/src/agent/runtime/sessionConfigOptionOverrideSync.js';
import { createNativeAgentHostSessionRuntimePlan } from '../../../../../../../../apps/cli/src/plugins/runtime/runtimeCore/plugin/session.js';
import { buildPluginSessionBindingInput } from '../../../../../../../../apps/cli/src/plugins/runtime/runtimeCore/plugin/sessionLaunch.js';
import { applyActiveModelFacts } from '../../../../../../../../apps/cli/src/providers/sessions/applyActiveModelFacts.js';
import { createMutableApiSessionClientFixture } from '../../../../../../../../apps/cli/src/testkit/backends/sessionFixtures.js';
import { createTestMetadata } from '../../../../../../../../apps/cli/src/testkit/backends/sessionMetadata.js';
import { parseDeepSeekModels } from '../../../../../../deepseek/src/provider/models.js';
import { createEventsFixture, createPluginContextFixture, createSdkExecFixture, createTerminalHostFixture } from '../../engine.testkit.js';
import { createClaudeNativeSessionRuntimeFromOperations } from '../../nativeRuntime.js';
import { resolveClaudeEffortForModel } from '../../reasoningEffort.js';
import { createClaudeAgentSdkTurnOperations } from './session.js';

it('reads observed low effort after a retained Claude SDK turn with a high catalog default', async () => {
  const { models: [probeModel] } = await parseDeepSeekModels({ data: [{
    id: 'deepseek-flash', name: 'DeepSeek Flash',
    effort: { supported_levels: ['low', 'high', 'max'], default_level: 'high' },
  }] });
  const model = ProviderModelDescriptorV1Schema.parse(probeModel);
  const providerBinding = {
    connectionId: ProviderConnectionIdSchema.parse('pc_deepseek_resume'), model,
    materialization: { v: 1, kind: 'spawnEnv' },
  } satisfies AgentSessionProviderBinding;
  const metadata = applyActiveModelFacts(createTestMetadata({
    flavor: 'claude', sessionModelsV1: { v: 1, agentId: 'claude', updatedAt: 4, currentModelId: model.id, availableModels: [] },
    sessionConfigOptionOverridesV1: { v: 1, updatedAt: 3, overrides: { reasoning_effort: { value: 'low', updatedAt: 3 } } },
  }), {
    selection: { modelId: model.id }, providerBinding,
    sessionBindingMetadata: {
      v: 1, connectionId: providerBinding.connectionId, contributionKey: null, connectionRevision: 1,
      model, protocol: 'anthropic', materialization: 'spawnEnv',
      compatibilityFingerprint: 'retained-compatibility', bindingSecurityFingerprint: 'retained-security',
      displaySnapshot: { providerName: 'DeepSeek', connectionName: 'DeepSeek', connectionRole: 'named', connectionDisplayNameMode: 'automatic' },
    },
  }, 'claude', null);
  const configuration = projectAgentSessionConfigurationFromMetadataSnapshot({
    metadata, modelSelection: { modelId: model.id, providerConnectionId: providerBinding.connectionId },
    providerModelOptions: model.modelOptions,
    mode: { value: null, updatedAtMs: 0 }, model: { value: model.id, updatedAtMs: 3 },
    permissionIntent: { value: 'default', updatedAtMs: 0 },
  });
  const nativeSessionId = 'retained-claude-flash-session';
  const sessionId = 'retained-happier-session';
  const exec = createSdkExecFixture();
  const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, { exec: exec.service });
  const operations = createClaudeAgentSdkTurnOperations({
    ctx, directory: '/tmp/claude-project', launchEnv: {}, permissionMode: 'default', happierSessionId: sessionId,
    supportsEffort: true, initialModelId: model.id, providerModel: model, initialProviderSessionId: nativeSessionId,
    initialEffort: resolveClaudeEffortForModel({ modelId: model.id, providerModel: model,
      effort: configuration.options.reasoning_effort?.value }),
  });
  const signal = new AbortController().signal;
  const publications = createNativeAgentSessionPublications({
    agentId: 'claude', session: null, signal, isCurrent: () => true, supportsInFlightSteer: false,
  });
  const context = { signal, session: { services: publications.services } } as unknown as AgentSessionRuntimeContext;
  const session = createClaudeNativeSessionRuntimeFromOperations({ ...operations, supportsEffort: true }, {
    kind: 'resume', sessionId, cwd: '/tmp/claude-project', providerSessionId: nativeSessionId, providerBinding, configuration,
  }, context);
  const storedSession = createMutableApiSessionClientFixture({ sessionId, metadata });
  const runtime = createNativeAgentSessionOperations(session, sessionId, undefined, undefined, undefined, undefined, undefined, {
    context, cwd: '/tmp/claude-project', connectedAccounts: [], capabilities: { open: ['resume'], delivery: ['newTurn'], cancel: false },
    cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
  }, publications);
  const contribution = createExternalContributionFixtures('claude');
  const plan = await createNativeAgentHostSessionRuntimePlan({
    backend: contribution.backend, agent: contribution.agent, policyAgentId: 'claude',
    sessionInput: buildPluginSessionBindingInput({ credentials: { token: 'test-home', encryption: null } }),
    createSessionRuntime: async () => runtime,
  });
  const createRuntime = plan.config.createSessionRuntime;
  if (!createRuntime) throw new Error('Missing native Session runtime factory');
  const opened = await createRuntime({ session: storedSession, metadata } as Parameters<typeof createRuntime>[0]);
  const source = opened.nativeRuntime?.models;
  if (!source) throw new Error('Missing native Session model source');
  const publisher = createSessionRuntimeModelsPublisher({ agentId: 'claude', session: storedSession, source });
  const readOwner = () => {
    const snapshot = storedSession.getMetadataSnapshot();
    if (!snapshot) throw new Error('The retained Session metadata was removed');
    const owner = createSessionOwnerMetadataV1({ metadata: snapshot });
    if (!owner.ok) throw new Error(`Invalid retained owner metadata: ${owner.unsupportedFields.join(', ')}`);
    return projectSessionOwnerCompatibilityViewV1({
      sharedMetadata: projectSessionSharedMetadataV1({ metadata: snapshot, agentState: null }),
      ownerMetadata: owner.ownerMetadata,
    });
  };
  try {
    await publisher.flush();
    const beforeTurn = projectSessionObservedControlsV1(readOwner());

    await operations.sendProviderTurnPrompt('Continue the retained Session');
    await vi.waitFor(() => expect(exec.spawnClient).toHaveBeenCalledOnce());
    expect(exec.spawnClient.mock.calls[0]?.[0].launch.args)
      .toEqual(expect.arrayContaining(['--resume', nativeSessionId, '--model', model.id, '--effort', 'low']));
    await exec.emit({ type: 'assistant', uuid: 'first-new-assistant', message: {
      role: 'assistant', model: model.id, content: [{ type: 'text', text: 'Ready' }],
    } });
    await publisher.flush();

    const ownerAfterTurn = readOwner();
    const afterTurn = projectSessionObservedControlsV1(ownerAfterTurn);
    expect({ beforeTurn, afterTurn }).toEqual({
      beforeTurn: { model: { id: model.id } },
      afterTurn: { model: { id: model.id, reasoningEffort: 'low' } },
    });
    expect(source.read().currentModelEvidence).toBe('provider_observed');
    expect(ownerAfterTurn.providerBindingV1?.model.modelOptions?.find(option => option.id === 'reasoning_effort')?.currentValue).toBe('high');
  } finally {
    publisher.dispose();
    await opened.operations.resetOrDisposeRuntime('session_end');
    publications.dispose();
    await storedSession.close();
  }
});
