import { describe, expect, it, vi } from 'vitest';
import { createPiSessionModelsSource } from '../../../../../../packages/plugins/pi/src/agent/runtime/modelsSource';

import type { Metadata } from '@/api/types';
import { createNativeAgentSessionPublications } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionPublications';
import { applySessionProviderBindingMetadataV1, readSessionProviderBindingMetadataStateV1, readSessionProviderBindingMetadataV1 } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import type { AuthorizedSessionModelTransitionTarget } from '@/providers/sessions/sessionModelTransitionCoordinator';
import {
  createSessionRuntimeModelsPublisher,
} from './sessionRuntimeModelsPublisher';
import type { AgentSessionHostServices } from '@happier-dev/plugin-sdk/agents/runtime';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol';
import {
  createSessionOwnerMetadataV1,
  projectSessionObservedControlsV1,
  projectSessionOwnerCompatibilityViewV1,
  projectSessionSharedMetadataV1,
} from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

type AgentSessionModelsSnapshot = ReturnType<
  Parameters<AgentSessionHostServices['models']['bind']>[0]['read']
>;

function createSource() {
  let snapshot: AgentSessionModelsSnapshot = { models: null };
  const listeners = new Set<(value: AgentSessionModelsSnapshot) => void>();
  return {
    read: () => snapshot,
    subscribe(listener: (value: AgentSessionModelsSnapshot) => void) {
      listeners.add(listener);
      listener(snapshot);
      return {
        dispose: () => {
          listeners.delete(listener);
        },
      };
    },
    publish(value: AgentSessionModelsSnapshot) {
      snapshot = value;
      for (const listener of listeners) listener(value);
    },
  };
}

function createSession(initial: Metadata) {
  let metadata = initial;
  const listeners = new Set<() => void>();
  let updateCount = 0;
  const updateMetadata = async (
    updater: (current: Metadata) => Metadata,
  ) => {
    updateCount += 1;
    metadata = updater(metadata);
    for (const listener of listeners) listener();
  };
  return {
    getMetadataSnapshot: () => metadata,
    updateMetadata,
    updateMetadataAsCurrentPublisher: updateMetadata,
    on(event: string, listener: () => void) {
      if (event === 'metadata-updated') listeners.add(listener);
      return this;
    },
    off(event: string, listener: () => void) {
      if (event === 'metadata-updated') listeners.delete(listener);
      return this;
    },
    listenerCount: () => listeners.size,
    updateCount: () => updateCount,
  };
}

function sessionRunnerRuntime(
  runtimeId: string,
  daemonId = 'daemon-1',
  runner = { pid: 123, processStartTimeMs: 1_000 },
) {
  return {
    v: 1 as const,
    sessionId: 'session-1',
    machineId: 'machine-1',
    daemonId,
    observedAtMs: 1,
    runner: {
      ...runner,
      runtimeId,
      cliVersion: '1.0.0',
      entrypointVersion: '1.0.0',
      processCommandHash: 'command-hash',
      entrypointSource: 'launch_spec' as const,
      startedBy: 'daemon' as const,
      startingMode: 'remote' as const,
    },
    daemon: {
      cliVersion: '1.0.0',
      startedWithCliVersion: '1.0.0',
      currentEntrypointVersion: runtimeId,
      currentEntrypointSource: 'launch_spec' as const,
    },
    versionState: 'current' as const,
    statusSource: 'daemon_tracking' as const,
    plannedRestart: {
      supported: true,
      eligible: true,
      disabledReason: null,
    },
  };
}

describe('createSessionRuntimeModelsPublisher', () => {
  it('goes on after the shared model name could not be written', async () => {
    const source = createSource();
    const written: string[] = [];
    let refused = true;
    const publisher = createSessionRuntimeModelsPublisher({
      agentId: 'opencode',
      session: createSession(createTestMetadata()),
      source,
      publishSharedModelPresentation: async modelId => {
        if (refused) throw Object.assign(new Error('forbidden'), { status: 403, code: 'forbidden' });
        written.push(modelId);
      },
    });

    source.publish({ models: null, currentModelId: 'first' });
    await publisher.flush();
    refused = false;
    source.publish({ models: null, currentModelId: 'second' });
    await publisher.flush();
    await publisher.stopAndDrain();

    expect(written).toEqual(['second']);
  });

  it('publishes the Provider-bound Pi state effort over the catalog default', async () => {
    const connectionId = ProviderConnectionIdSchema.parse('pc_pi_effort');
    const model = { id: 'vendor/reasoner', name: 'Reasoner', modelOptions: [{
      id: 'reasoning_effort', name: 'Effort', type: 'select', currentValue: 'high',
      options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }],
    }] };
    const session = createSession(applySessionProviderBindingMetadataV1(createTestMetadata({
      sessionModelsV1: { v: 1, agentId: 'pi', updatedAt: 1, currentModelId: model.id, availableModels: [model] },
    }), {
      v: 1, connectionId, contributionKey: null, connectionRevision: 1, model,
      protocol: 'openai-responses', materialization: 'spawnEnv',
      compatibilityFingerprint: 'compatibility', bindingSecurityFingerprint: 'security',
      displaySnapshot: { providerName: 'Provider', connectionName: 'Work',
        connectionRole: 'named', connectionDisplayNameMode: 'custom' },
    }));
    const source = createPiSessionModelsSource({ providerModelId: model.id, providerConnectionId: connectionId,
      readState: async () => ({ model: { provider: 'happier-provider', id: model.id }, thinkingLevel: 'low' }),
      onError: error => { throw error; },
    });
    const publisher = createSessionRuntimeModelsPublisher({ agentId: 'pi', session, source });
    const readEffort = () => session.getMetadataSnapshot().sessionModelsV1?.availableModels[0]?.modelOptions?.[0]?.currentValue;
    try {
      await publisher.flush();
      expect(readEffort()).toBe('high');
      await source.refresh();
      await publisher.flush();
      expect(readEffort()).toBe('low');
      expect(readSessionProviderBindingMetadataV1(session.getMetadataSnapshot())?.model?.modelOptions?.[0]?.currentValue).toBe('high');
    } finally { publisher.dispose(); source.dispose(); }
  });

  it('projects catalog telemetry independently of exact runtime proof', async () => {
    const source = createSource();
    const session = createSession(createTestMetadata());
    const publications = createNativeAgentSessionPublications({ agentId: 'opencode', session: null,
      signal: new AbortController().signal, isCurrent: () => true, supportsInFlightSteer: false });
    const binding = publications.services.models.bind(source);
    const selection = { agentTargetKey: 'agent:happier.agent.opencode/opencode',
      providerConnectionId: null, modelId: 'openai/gpt-4.1-mini' };
    const runner = { pid: 2358024, processStartTimeMs: 945567640 };
    const publisher = createSessionRuntimeModelsPublisher({ agentId: 'opencode',
      agentTargetKey: selection.agentTargetKey, runnerProcessIdentity: runner,
      session, source: publications.modelsSource });
    try {
      source.publish({ currentModelId: selection.modelId, observedAt: 0, catalogConfidence: 'account_unverified',
        models: [{ id: selection.modelId, name: 'GPT-4.1 Mini' }] });
      await publisher.flush();
      expect(session.getMetadataSnapshot().sessionModelsV1).toMatchObject({
        currentModelId: selection.modelId, availableModels: [],
      });
      expect(session.getMetadataSnapshot().sessionModelsV1?.activeSelectionV1).toBeUndefined();
      source.publish({ currentModelId: null, observedAt: 0, catalogConfidence: 'account_unverified', models: [] });
      await publisher.flush();
      expect(session.getMetadataSnapshot().sessionModelsV1?.activeSelectionV1).toBeUndefined();
    } finally { publisher.dispose(); binding.dispose(); publications.dispose(); }
  });
  it.each([
    { hasRetainedRow: false, agentId: 'opencode', observed: 'low', expected: 'low', offChoice: 'none' },
    { hasRetainedRow: true, agentId: 'opencode', observed: 'low', expected: 'low', offChoice: 'none' },
    { hasRetainedRow: false, agentId: 'pi', observed: 'off', expected: 'none', offChoice: 'none' },
    { hasRetainedRow: true, agentId: 'pi', observed: 'off', expected: 'off', offChoice: 'off' },
  ])('publishes $agentId effort $observed as $expected (retained row: $hasRetainedRow)', async ({
    hasRetainedRow, agentId, observed, expected, offChoice,
  }) => {
    const connectionId = ProviderConnectionIdSchema.parse('pc_bound_effort');
    const model = { id: 'vendor/reasoner', name: 'Reasoner', modelOptions: [{
      id: 'reasoning_effort', name: 'Effort', type: 'select', currentValue: 'high',
      options: [{ value: offChoice, name: 'Off' }, { value: 'low', name: 'Low' }, { value: 'high', name: 'High' }],
    }] };
    const unrelated = { id: 'vendor/unverified', name: 'Unverified' };
    const session = createSession(applySessionProviderBindingMetadataV1(createTestMetadata({
      ...(hasRetainedRow ? { sessionModelsV1: { v: 1, agentId, updatedAt: 1,
        currentModelId: model.id, availableModels: [model, unrelated] } } : {}),
    }), {
      v: 1, connectionId, contributionKey: null, connectionRevision: 1, model,
      protocol: 'openai-chat', materialization: 'spawnEnv',
      compatibilityFingerprint: 'compatibility', bindingSecurityFingerprint: 'security',
      displaySnapshot: { providerName: 'Provider', connectionName: 'Work',
        connectionRole: 'named', connectionDisplayNameMode: 'custom' },
    }));
    const source = createSource();
    const publications = createNativeAgentSessionPublications({ agentId, session: null,
      signal: new AbortController().signal, isCurrent: () => true, supportsInFlightSteer: false });
    const binding = publications.services.models.bind(source);
    const publisher = createSessionRuntimeModelsPublisher({ agentId,
      session, source: publications.modelsSource });
    try {
      source.publish({ currentModelId: model.id, observedAt: 0, catalogConfidence: 'account_unverified',
        models: [{ id: model.id, name: model.name }, unrelated],
        currentReasoningEffort: { providerConnectionId: connectionId, modelId: model.id, value: observed } });
      await publisher.flush();
      const metadata = session.getMetadataSnapshot();
      expect(projectSessionObservedControlsV1(metadata)?.model).toEqual({ id: model.id, reasoningEffort: expected });
      expect(metadata.sessionModelsV1).toMatchObject({
        currentModel: { id: model.id, modelOptions: [{ id: 'reasoning_effort', currentValue: expected }] },
        availableModels: [],
      });
      expect(readSessionProviderBindingMetadataV1(metadata)?.model?.modelOptions?.[0]?.currentValue).toBe('high');
    } finally { publisher.dispose(); binding.dispose(); publications.dispose(); }
  });
  it.each([false, true])('keeps catalog readback separate from current-runner proof (prior observation: %s)', async (hasPriorObservation) => {
    const source = createSource();
    source.publish({ currentModelId: null, models: [{ id: 'configured', name: 'Configured' }] });
    const selection = { agentTargetKey: 'backend:generic-agent', providerConnectionId: null, modelId: 'prior' } as const;
    const session = createSession(createTestMetadata(hasPriorObservation ? { sessionModelsV1: {
      v: 1, agentId: 'generic-agent', updatedAt: 1, currentModelId: 'prior', availableModels: [{ id: 'prior', name: 'Prior' }],
      activeSelectionV1: { v: 1, source: 'runtime_readback', selection, runner: { pid: 1, processStartTimeMs: 1 } },
    } } : {}));
    const runner = { pid: 123, processStartTimeMs: 1_000 };
    const publisher = createSessionRuntimeModelsPublisher({ agentId: 'generic-agent', agentTargetKey: selection.agentTargetKey,
      runnerProcessIdentity: runner, session, source });
    try {
      await publisher.flush();
      expect(session.getMetadataSnapshot().sessionModelsV1?.currentModelId).toBe(hasPriorObservation ? 'prior' : undefined);
      expect(session.getMetadataSnapshot().sessionModelsV1?.activeSelectionV1).toBeUndefined();
      source.publish({ currentModelId: 'actual', models: [{ id: 'configured', name: 'Configured' }, { id: 'actual', name: 'Actual' }] });
      await publisher.flush();
      expect(session.getMetadataSnapshot().sessionModelsV1?.currentModelId).toBe('actual');
      expect(session.getMetadataSnapshot().sessionModelsV1?.activeSelectionV1).toBeUndefined();
      expect(session.getMetadataSnapshot().sessionModelsV1?.availableModels).toContainEqual({ id: 'configured', name: 'Configured' });
    } finally { publisher.dispose(); }
  });
  it('retains the coordinator’s Connected Account readback through catalog updates and revocation', async () => {
    const source = createSource();
    const session = createSession(createTestMetadata());
    const connectedAccountSelection = { source: 'connected_account' as const, agentTargetKey: 'backend:codex', modelId: 'shared-model',
      endpointTemplateId: 'responses', purpose: { consumer: { pluginId: 'acme.gateway', localId: 'gateway' }, purpose: 'inference' } };
    const runner = { pid: 42, processStartTimeMs: 1 };
    const selection = { agentTargetKey: 'backend:codex', providerConnectionId: null, modelId: 'shared-model' };
    const activeSelectionV1 = { v: 2, selection, source: 'runtime_readback', runner, connectedAccountSelection } as const;
    const publisher = createSessionRuntimeModelsPublisher({ agentId: 'codex', agentTargetKey: 'backend:codex',
      runnerProcessIdentity: runner, session, source });
    try {
      source.publish({ observedAt: 2, currentModelId: 'shared-model', models: [] });
      await publisher.flush();
      expect(session.getMetadataSnapshot().sessionModelsV1?.activeSelectionV1).toBeUndefined();
      await publisher.publishActiveSelection({ selection, activeSelectionV1, publishActive: async () => {} });
      source.publish({ observedAt: 3, currentModelId: 'other-model', models: [] });
      await publisher.flush();
      expect(session.getMetadataSnapshot().sessionModelsV1?.activeSelectionV1).toEqual(activeSelectionV1);
      await publisher.releaseActiveSelectionAuthority({ selection });
      expect(session.getMetadataSnapshot().sessionModelsV1?.activeSelectionV1).toBeUndefined();
    } finally { publisher.dispose(); }
  });

  it('replaces historical membership and controls with a full runtime observation including empty', async () => {
    const source = createSource();
    const oldState = { v: 1 as const, agentId: 'claude', updatedAt: 1, currentModelId: 'current', availableModels: [
      { id: 'current', name: 'Current', modelOptions: [{ id: 'removed', name: 'Removed', type: 'boolean', currentValue: 'true' }] },
      { id: 'removed', name: 'Removed' },
    ] };
    const session = createSession({ sessionModelsV1: oldState,
      acpSessionModelsV1: { ...oldState, availableModels: [{ id: 'legacy', name: 'Legacy' }] } } as Metadata);
    const publisher = createSessionRuntimeModelsPublisher({ agentId: 'claude', session, source });
    source.publish({ observedAt: 10, models: [{ id: 'current', name: 'Current' }] });
    await publisher.flush();
    expect(session.getMetadataSnapshot().sessionModelsV1).toMatchObject({ updatedAt: 10,
      availableModels: [{ id: 'current', name: 'Current' }] });
    expect(session.getMetadataSnapshot().sessionModelsV1?.availableModels[0]).not.toHaveProperty('modelOptions');
    source.publish({ observedAt: 0, currentModelId: 'current', models: [{ id: 'current', name: 'Current', contextWindowTokens: 200_000 }] });
    await publisher.flush();
    expect(session.getMetadataSnapshot().sessionModelsV1).toMatchObject({ updatedAt: 10,
      availableModels: [{ id: 'current', name: 'Current', contextWindowTokens: 200_000 }] });
    expect(session.getMetadataSnapshot().sessionModelsV1?.availableModels[0]).not.toHaveProperty('modelOptions');
    source.publish({ observedAt: 20, models: [] });
    await publisher.flush();
    expect(session.getMetadataSnapshot().sessionModelsV1).toMatchObject({ updatedAt: 20, availableModels: [] });
    publisher.dispose();
  });

  it('publishes nothing when a later observation repeats the same catalog and current model', async () => {
    const source = createSource();
    const session = createSession({} as Metadata);
    const publisher = createSessionRuntimeModelsPublisher({ agentId: 'claude', session, source });
    try {
      source.publish({ observedAt: 10, currentModelId: 'listed', models: [{ id: 'listed', name: 'Listed' }] });
      await publisher.flush();
      const written = session.updateCount();
      // Each Turn re-observes the unchanged runtime catalog; only a real change is published.
      for (const observedAt of [20, 30, 40]) {
        source.publish({ observedAt, currentModelId: 'listed', models: [{ id: 'listed', name: 'Listed' }] });
        await publisher.flush();
      }
      expect(session.updateCount() - written).toBe(0);
      expect(session.getMetadataSnapshot().sessionModelsV1).toMatchObject({ updatedAt: 10 });
      source.publish({ observedAt: 50, currentModelId: 'listed', models: [{ id: 'listed', name: 'Listed' }, { id: 'new', name: 'New' }] });
      await publisher.flush();
      expect(session.updateCount() - written).toBe(1);
      expect(session.getMetadataSnapshot().sessionModelsV1).toMatchObject({ updatedAt: 50 });
      source.publish({ observedAt: 60, currentModelId: 'listed', models: [{ id: 'listed', name: 'Listed', searchRank: 2 }, { id: 'new', name: 'New' }] });
      await publisher.flush();
      expect(session.updateCount() - written).toBe(2);
      expect(session.getMetadataSnapshot().sessionModelsV1).toMatchObject({ updatedAt: 60,
        availableModels: [{ id: 'listed', name: 'Listed', searchRank: 2 }, { id: 'new', name: 'New' }] });
    } finally { publisher.dispose(); }
  });

  it('preserves catalog observation time through current facts and same-Agent source unbind', async () => {
    const source = createSource();
    const session = createSession({} as Metadata);
    const publisher = createSessionRuntimeModelsPublisher({ agentId: 'claude', session, source });
    source.publish({ models: [{ id: 'listed', name: 'Listed' }], currentModelId: 'listed', observedAt: 10 });
    await publisher.flush();
    source.publish({ models: [{ id: 'listed', name: 'Listed', contextWindowTokens: 1_000_000 }], currentModelId: 'listed', observedAt: 10 });
    await publisher.flush();
    expect(session.getMetadataSnapshot().sessionModelsV1).toMatchObject({ updatedAt: 10,
      availableModels: [{ id: 'listed', contextWindowTokens: 1_000_000 }] });
    source.publish({ models: null });
    await publisher.flush();
    expect(session.getMetadataSnapshot().sessionModelsV1).toMatchObject({ updatedAt: 10,
      availableModels: [{ id: 'listed', contextWindowTokens: 1_000_000 }] });
    publisher.dispose();
  });

  it('does not let static telemetry claim catalog membership over observed metadata', async () => {
    const source = createSource();
    const session = createSession({ sessionModelsV1: { v: 1, agentId: 'claude', updatedAt: 10,
      currentModelId: 'listed', availableModels: [{ id: 'listed', name: 'Listed' }] } } as Metadata);
    const publisher = createSessionRuntimeModelsPublisher({ agentId: 'claude', session, source });
    source.publish({ observedAt: 0, currentModelId: 'listed', models: [
      { id: 'static-only', name: 'Static only' }, { id: 'listed', name: 'Listed', contextWindowTokens: 1_000_000 },
    ] });
    await publisher.flush();
    expect(session.getMetadataSnapshot().sessionModelsV1).toMatchObject({ updatedAt: 10,
      availableModels: [{ id: 'listed', contextWindowTokens: 1_000_000 }] });
    publisher.dispose();
  });

  it('preserves a same-process startup active fact over the first lagging runtime publication', async () => {
    const source = createSource();
    source.publish({
      currentModelId: 'old-model',
      models: [
        { id: 'old-model', name: 'Old model' },
        { id: 'next-model', name: 'Next model' },
      ],
    });
    const activeSelectionV1 = {
      v: 1 as const,
      selection: {
        agentTargetKey: 'agent:happier.agent.qwen/qwen' as const,
        providerConnectionId: null,
        modelId: 'next-model',
      },
      source: 'runtime_apply' as const,
      runner: {
        pid: 123,
        processStartTimeMs: 1_000,
      },
    };
    const session = createSession(createTestMetadata({
      sessionModelsV1: {
        v: 1,
        agentId: 'qwen',
        updatedAt: 1,
        currentModelId: 'next-model',
        availableModels: [
          { id: 'old-model', name: 'Old model' },
          { id: 'next-model', name: 'Next model' },
        ],
      },
    }));

    const publisher = createSessionRuntimeModelsPublisher({
      agentId: 'qwen',
      agentTargetKey: 'agent:happier.agent.qwen/qwen',
      runnerProcessIdentity: activeSelectionV1.runner,
      initialActiveSelection: activeSelectionV1,
      session,
      source,
    });
    await publisher.flush();

    expect(session.getMetadataSnapshot().sessionModelsV1).toMatchObject({
      currentModelId: 'next-model',
    });
    publisher.dispose();
  });

  it.each(['native', 'connected_account'] as const)('keeps %s model proof until the coordinator publishes a change', async (route) => {
    const source = createSource();
    const agentTargetKey = 'agent:happier.agent.opencode/opencode' as const;
    const runner = { pid: 123, processStartTimeMs: 1_000 };
    const models = [{ id: 'vendor/one', name: 'One' }, { id: 'vendor/two', name: 'Two' }];
    const session = createSession(createTestMetadata());
    const connectedAccountSelection = {
      source: 'connected_account' as const, modelId: 'vendor/one', agentTargetKey, endpointTemplateId: 'responses',
      purpose: { consumer: { pluginId: 'acme.gateway', localId: 'gateway' }, purpose: 'inference' },
    };
    source.publish({ currentModelId: 'vendor/one', models });
    const publisher = createSessionRuntimeModelsPublisher({
      agentId: 'opencode', agentTargetKey, runnerProcessIdentity: runner, session, source,
      initialActiveSelection: {
        ...(route === 'connected_account' ? { v: 2 as const, connectedAccountSelection } : { v: 1 as const }),
        selection: { agentTargetKey, providerConnectionId: null, modelId: 'vendor/one' },
        source: 'runtime_apply', runner,
      },
    });
    try {
      await publisher.flush();
      source.publish({ currentModelId: 'vendor/two', currentModelEvidence: 'provider_selection_committed', models });
      await publisher.flush();
      expect(session.getMetadataSnapshot().sessionModelsV1).toMatchObject({
        currentModelId: 'vendor/one',
        activeSelectionV1: {
          source: 'runtime_apply',
          selection: { providerConnectionId: null, modelId: 'vendor/one' },
          ...(route === 'connected_account' ? { connectedAccountSelection } : {}),
        },
      });
    } finally { publisher.dispose(); }
  });

  it('preserves producer-declared controls through current-only telemetry', async () => {
    const source = createSource();
    const session = createSession(createTestMetadata({
      sessionModelsV1: {
        v: 1,
        agentId: 'claude',
        updatedAt: 1,
        currentModelId: 'claude-opus-5',
        availableModels: [{
          id: 'claude-opus-5',
          name: 'Opus 5',
          extendedContextModelId: 'claude-opus-5[1m]',
          modelOptions: [
            {
              id: 'reasoning_effort',
              name: 'Thinking',
              type: 'select',
              currentValue: 'high',
              options: [{ value: 'xhigh', name: 'XHigh' }],
            },
            {
              id: 'ultracode',
              name: 'Ultracode',
              type: 'boolean',
              currentValue: 'false',
              overridesWhenOn: { optionIds: ['reasoning_effort'], forcedValue: 'xhigh' },
            },
          ],
        }],
      },
    }));
    // Current-only telemetry carries no new catalog observation or control authority.
    source.publish({
      observedAt: 0,
      currentModelId: 'claude-opus-5',
      models: [{
        id: 'claude-opus-5',
        name: 'Opus 5',
        modelOptions: [{
          id: 'reasoning_effort',
          name: 'Thinking',
          type: 'select',
          currentValue: 'high',
          options: [{ value: 'xhigh', name: 'XHigh' }],
        }],
      }],
    });
    const publisher = createSessionRuntimeModelsPublisher({
      agentId: 'claude',
      agentTargetKey: 'agent:happier.agent.claude/claude',
      runnerProcessIdentity: { pid: 123, processStartTimeMs: 1_000 },
      session,
      source,
    });
    await publisher.flush();

    const published = session.getMetadataSnapshot().sessionModelsV1;
    expect(published?.availableModels[0]?.extendedContextModelId).toBe('claude-opus-5[1m]');
    expect(published?.availableModels[0]?.modelOptions?.find(
      (option) => option.id === 'ultracode',
    )?.overridesWhenOn).toEqual({ optionIds: ['reasoning_effort'], forcedValue: 'xhigh' });
    publisher.dispose();
  });

  it('serializes transition truth over lagging runtime publication and retains it across daemon replacement', async () => {
    const source = createSource();
    const session = createSession(createTestMetadata({
      sessionRunnerRuntimeV1: sessionRunnerRuntime('runner-generation-1'),
      sessionModelsV1: {
        v: 1,
        agentId: 'qwen',
        updatedAt: 1,
        currentModelId: 'old-model',
        availableModels: [
          { id: 'old-model', name: 'Old model' },
          { id: 'next-model', name: 'Next model' },
        ],
      },
    }));
    source.publish({
      currentModelId: 'old-model',
      models: [
        { id: 'old-model', name: 'Old model' },
        { id: 'next-model', name: 'Next model' },
      ],
    });
    const publisher = createSessionRuntimeModelsPublisher({
      agentId: 'qwen',
      agentTargetKey: 'agent:happier.agent.qwen/qwen',
      runnerProcessIdentity: { pid: 123, processStartTimeMs: 1_000 },
      session,
      source,
    });
    await publisher.flush();

    await publisher.publishActiveSelection({
      selection: {
        agentTargetKey: 'agent:happier.agent.qwen/qwen',
        providerConnectionId: null,
        modelId: 'next-model',
      },
      activeSelectionV1: {
        v: 1,
        selection: {
          agentTargetKey: 'agent:happier.agent.qwen/qwen',
          providerConnectionId: null,
          modelId: 'next-model',
        },
        source: 'runtime_apply',
        runner: {
          pid: 123,
          processStartTimeMs: 1_000,
        },
      },
      publishActive: async () => {
        await session.updateMetadata((metadata) => ({
          ...metadata,
          sessionModelsV1: {
            ...metadata.sessionModelsV1!,
            updatedAt: 2,
            currentModelId: 'next-model',
          },
        }));
      },
    });

    expect(session.getMetadataSnapshot().sessionModelsV1).toMatchObject({
      currentModelId: 'next-model',
    });

    await session.updateMetadata((metadata) => ({
      ...metadata,
      sessionRunnerRuntimeV1: sessionRunnerRuntime(
        'runner-generation-1',
        'replacement-daemon',
      ),
    }));
    await publisher.flush();
    expect(session.getMetadataSnapshot().sessionModelsV1).toMatchObject({
      currentModelId: 'next-model',
    });

    source.publish({
      currentModelId: 'next-model',
      models: [
        { id: 'old-model', name: 'Old model' },
        { id: 'next-model', name: 'Next model' },
      ],
    });
    await publisher.flush();
    expect(session.getMetadataSnapshot().sessionModelsV1).toMatchObject({
      currentModelId: 'next-model',
    });

    source.publish({
      currentModelId: 'old-model',
      models: [
        { id: 'old-model', name: 'Old model' },
        { id: 'next-model', name: 'Next model' },
      ],
    });
    await publisher.flush();
    expect(session.getMetadataSnapshot().sessionModelsV1).toMatchObject({
      currentModelId: 'next-model',
      activeSelectionV1: {
        selection: {
          modelId: 'next-model',
        },
        source: 'runtime_apply',
      },
    });

    await publisher.releaseActiveSelectionAuthority({
      selection: {
        agentTargetKey: 'agent:happier.agent.qwen/qwen',
        providerConnectionId: null,
        modelId: 'old-model',
      },
    });
    expect(session.getMetadataSnapshot().sessionModelsV1).toMatchObject({
      currentModelId: 'next-model',
      activeSelectionV1: {
        selection: {
          modelId: 'next-model',
        },
        source: 'runtime_apply',
      },
    });
    publisher.dispose();
  });

  it('does not promote a catalog fallback to exact runtime readback', async () => {
    const source = createSource();
    const session = createSession({
      sessionModelsV1: {
        v: 1,
        agentId: 'qwen',
        updatedAt: 1,
        currentModelId: 'fallback-model',
        availableModels: [{
          id: 'fallback-model',
          name: 'Fallback model',
        }],
      },
    } as Metadata);
    const publisher = createSessionRuntimeModelsPublisher({
      agentId: 'qwen',
      agentTargetKey: 'agent:happier.agent.qwen/qwen',
      runnerProcessIdentity: {
        pid: 123,
        processStartTimeMs: 1_000,
      },
      session,
      source,
    });

    source.publish({
      currentModelId: null,
      models: [{
        id: 'fallback-model',
        name: 'Fallback model',
      }],
    });
    await publisher.flush();

    expect(
      session.getMetadataSnapshot().sessionModelsV1?.activeSelectionV1,
    ).toBeUndefined();
    publisher.dispose();
  });

  it('replaces the catalog while preserving selection and retains its observation on binding clear', async () => {
    const source = createSource();
    const session = createSession({
      sessionModelsV1: {
        v: 1,
        agentId: 'cursor',
        updatedAt: 1,
        currentModelId: 'standard',
        availableModels: [{ id: 'standard', name: 'Standard' }],
      },
    } as Metadata);
    const publisher = createSessionRuntimeModelsPublisher({ agentId: 'cursor', session, source });

    source.publish({
      models: [{
        id: 'runtime',
        name: 'Runtime',
        contextWindowTokens: 400_000,
        modelOptions: [{
          id: 'effort',
          name: 'Effort',
          type: 'select',
          currentValue: 'high',
          options: [{ value: 'high', name: 'High' }],
        }],
      }],
    });
    await publisher.flush();

    expect(session.getMetadataSnapshot().sessionModelsV1).toMatchObject({
      currentModelId: 'standard',
      availableModels: [
        { id: 'runtime', name: 'Runtime', contextWindowTokens: 400_000 },
      ],
    });

    const lastObservation = session.getMetadataSnapshot().sessionModelsV1;
    source.publish({ models: null });
    await publisher.flush();
    expect(session.getMetadataSnapshot().sessionModelsV1).toEqual(lastObservation);
    publisher.dispose();
  });

  it('uses the latest runtime snapshot and recomputes when standard evidence changes', async () => {
    const source = createSource();
    const session = createSession({} as Metadata);
    const publisher = createSessionRuntimeModelsPublisher({ agentId: 'cursor', session, source });
    source.publish({ currentModelId: 'runtime', models: [{ id: 'runtime', name: 'Runtime' }] });
    await publisher.flush();
    source.publish({ currentModelId: 'latest', models: [{ id: 'latest', name: 'Latest' }] });
    await publisher.flush();
    expect(session.getMetadataSnapshot().sessionModelsV1?.availableModels.map((model) => model.id)).toEqual(['latest']);

    await session.updateMetadata((current) => ({
      ...current,
      acpSessionModelsV1: {
        v: 1,
        agentId: 'cursor',
        updatedAt: 5,
        currentModelId: 'standard',
        availableModels: [{ id: 'standard', name: 'Standard' }],
      },
    }));
    await publisher.flush();
    expect(session.getMetadataSnapshot().sessionModelsV1?.availableModels.map((model) => model.id)).toEqual([
      'latest',
    ]);

    const lastObservation = session.getMetadataSnapshot().sessionModelsV1;
    source.publish({ models: null });
    await publisher.flush();
    expect(session.getMetadataSnapshot().sessionModelsV1).toEqual(lastObservation);
    publisher.dispose();
  });

  it('prefers a valid provider current model over stale previous and base selections', async () => {
    const source = createSource();
    const session = createSession({
      sessionModelsV1: {
        v: 1,
        agentId: 'grok',
        updatedAt: 1,
        currentModelId: 'stale-base',
        availableModels: [{
          id: 'stale-base',
          name: 'Stale base',
          modelOptions: [{
            id: 'base-only',
            name: 'Base only',
            type: 'boolean',
            currentValue: 'false',
          }],
        }],
      },
    } as Metadata);
    const publisher = createSessionRuntimeModelsPublisher({ agentId: 'grok', session, source });

    source.publish({
      currentModelId: 'provider-current',
      models: [
        {
          id: 'provider-current',
          name: 'Provider current',
          modelOptions: [{
            id: 'effort',
            name: 'Effort',
            category: 'thought_level',
            type: 'select',
            currentValue: 'high',
            options: [{ value: 'high', name: 'High' }],
            groups: [{ id: ' levels ', name: 'Levels', options: [{ value: 'high', name: 'High' }] }],
          }],
        },
        { id: 'stale-base', name: 'Stale base' },
      ],
    });
    await publisher.flush();

    expect(session.getMetadataSnapshot().sessionModelsV1?.currentModelId).toBe('provider-current');
    expect(session.getMetadataSnapshot().sessionModelsV1?.availableModels).toEqual([
      expect.objectContaining({
        id: 'provider-current',
        modelOptions: [expect.objectContaining({ id: 'effort', category: 'thought_level', currentValue: 'high',
          groups: [{ id: ' levels ', name: 'Levels', options: [{ value: 'high', name: 'High' }] }],
        })],
      }),
      expect.objectContaining({
        id: 'stale-base',
      }),
    ]);
    publisher.dispose();
  });

  it('removes historical optional facts omitted by a full runtime catalog', async () => {
    const source = createSource();
    const session = createSession({
      sessionModelsV1: {
        v: 1,
        agentId: 'opencode',
        updatedAt: 1,
        currentModelId: 'provider-current',
        availableModels: [{
          id: 'provider-current',
          name: 'Authorized model',
          description: 'Authorized Provider descriptor',
          contextWindowTokens: 200_000,
          modelOptions: [{
            id: 'reasoning',
            name: 'Reasoning',
            type: 'select',
            currentValue: 'high',
            options: [{ value: 'high', name: 'High' }],
          }],
        }],
      },
    } as Metadata);
    const publisher = createSessionRuntimeModelsPublisher({
      agentId: 'opencode',
      session,
      source,
    });

    source.publish({
      currentModelId: 'provider-current',
      models: [{
        id: 'provider-current',
        name: 'Runtime model',
      }],
    });
    await publisher.flush();

    expect(
      session.getMetadataSnapshot().sessionModelsV1?.availableModels,
    ).toEqual([{
      id: 'provider-current',
      name: 'Runtime model',

    }]);
    publisher.dispose();
  });

  it.each([true, false])('combines initial Provider facts and catalog in one publication (runtime observed: %s)', async runtimeObserved => {
    const connectionId = ProviderConnectionIdSchema.parse('pc_runtime_suppression');
    const target = {
      selection: {
        agentTargetKey: 'backend:generic-agent',
        providerConnectionId: connectionId,
        modelId: 'provider-current',
      },
      policy: 'live',
      providerBinding: {
        connectionId,
        upstream: {
          protocol: 'openai-responses',
          normalizedUrl: 'https://provider.example/v1',
          credential: 'apiKey',
        },
        model: {
          id: 'provider-current',
          name: 'Authorized Provider model',
          description: 'Provider-authored description',
          contextWindowTokens: 200_000,
          modelOptions: [
            {
              id: 'reasoning_effort',
              name: 'Reasoning effort',
              type: 'select',
              currentValue: 'high',
              options: [{ value: 'high', name: 'High' }],
            },
            {
              id: 'ultracode',
              name: 'Ultracode',
              type: 'boolean',
              currentValue: 'false',
            },
            {
              id: 'provider_only',
              name: 'Provider-only fact',
              type: 'boolean',
              currentValue: 'true',
            },
          ],
        },
        materialization: { v: 1, kind: 'spawnEnv' },
      },
      sessionBindingMetadata: {
        v: 1,
        connectionId,
        contributionKey: null,
        connectionRevision: 1,
        model: { id: 'provider-current', name: 'Authorized Provider model' },
        protocol: 'openai-responses',
        materialization: 'spawnEnv',
        compatibilityFingerprint: 'compatibility',
        bindingSecurityFingerprint: 'security',
        displaySnapshot: { providerName: 'Provider', connectionName: 'Work',
          connectionRole: 'named', connectionDisplayNameMode: 'custom' },
      },
      runtimeBindingBasis: null,
      revalidateBeforeEffect: async () => true,
    } satisfies AuthorizedSessionModelTransitionTarget;
    const source = createSource();
    if (runtimeObserved) source.publish({
      observedAt: 0,
      currentModelId: 'provider-current',
      models: [{
        id: 'provider-current',
        name: 'Runtime model',
        suppressedModelOptionIds: ['reasoning_effort', 'ultracode'],
      }],
    });
    const session = createSession(createTestMetadata({}));
    const publisher = createSessionRuntimeModelsPublisher({
      agentId: 'generic-agent',
      agentTargetKey: target.selection.agentTargetKey,
      runnerProcessIdentity: { pid: 123, processStartTimeMs: 1_000 },
      initialActiveTarget: target,
      session,
      source,
    });

    await publisher.flush();

    expect(session.getMetadataSnapshot().sessionModelsV1?.currentModelId).toBe(runtimeObserved ? 'provider-current' : undefined);
    expect(session.updateCount()).toBe(1);
    if (!runtimeObserved) {
      expect(session.getMetadataSnapshot().sessionModelsV1).toBeUndefined();
    }
    expect(readSessionProviderBindingMetadataStateV1(session.getMetadataSnapshot())).toMatchObject({
      kind: 'valid', binding: target.sessionBindingMetadata,
    });
    // A descriptive binding without a runtime basis is not exact Provider proof.
    expect(session.getMetadataSnapshot().sessionModelsV1?.activeSelectionV1).toBeUndefined();
    expect(session.getMetadataSnapshot().sessionModelsV1?.availableModels).toEqual(runtimeObserved ? [{
      id: 'provider-current',
      name: 'Runtime model',
      description: 'Provider-authored description',
      contextWindowTokens: 200_000,
      modelOptions: [{
        id: 'provider_only',
        name: 'Provider-only fact',
        type: 'boolean',
        currentValue: 'true',
      }],
    }] : undefined);
    publisher.dispose();
    if (runtimeObserved) {
      const nativeTarget = { ...target,
        selection: { ...target.selection, providerConnectionId: null },
        providerBinding: null, sessionBindingMetadata: null,
      } satisfies AuthorizedSessionModelTransitionTarget;
      const nativeSession = createSession(session.getMetadataSnapshot());
      const nativePublisher = createSessionRuntimeModelsPublisher({
        agentId: 'generic-agent', agentTargetKey: nativeTarget.selection.agentTargetKey,
        runnerProcessIdentity: { pid: 124, processStartTimeMs: 2_000 },
        initialActiveTarget: nativeTarget, session: nativeSession, source,
      });
      try {
        await nativePublisher.flush();
        expect(nativeSession.updateCount()).toBe(1);
        expect(readSessionProviderBindingMetadataStateV1(nativeSession.getMetadataSnapshot())).toEqual({ kind: 'absent' });
        expect(nativeSession.getMetadataSnapshot().sessionModelsV1?.activeSelectionV1).toBeUndefined();
      } finally { nativePublisher.dispose(); }
    }
  });

  it('does not restore stale legacy options omitted by canonical model facts', async () => {
    const source = createSource();
    const session = createSession({
      sessionModelsV1: {
        v: 1,
        agentId: 'opencode',
        updatedAt: 2,
        currentModelId: 'provider-current',
        availableModels: [{
          id: 'provider-current',
          name: 'Canonical Provider model',
        }],
      },
      acpSessionModelsV1: {
        v: 1,
        agentId: 'opencode',
        updatedAt: 1,
        currentModelId: 'provider-current',
        availableModels: [{
          id: 'provider-current',
          name: 'Legacy Provider model',
          modelOptions: [{
            id: 'stale-option',
            name: 'Stale option',
            type: 'select',
            currentValue: 'stale',
          }],
        }],
      },
    } as Metadata);
    const publisher = createSessionRuntimeModelsPublisher({
      agentId: 'opencode',
      session,
      source,
    });

    await publisher.flush();

    expect(session.getMetadataSnapshot().sessionModelsV1).toEqual({
      v: 1,
      agentId: 'opencode',
      updatedAt: 2,
      currentModelId: 'provider-current',
      availableModels: [{
        id: 'provider-current',
        name: 'Canonical Provider model',
      }],
    });
    publisher.dispose();
  });

  it('removes a replaced standard ACP contribution without deleting the runtime contribution', async () => {
    const source = createSource();
    const session = createSession({} as Metadata);
    const publisher = createSessionRuntimeModelsPublisher({ agentId: 'cursor', session, source });
    source.publish({ models: [{ id: 'runtime', name: 'Runtime' }] });
    await publisher.flush();
    await session.updateMetadata((current) => ({
      ...current,
      acpSessionModelsV1: {
        v: 1,
        agentId: 'cursor',
        updatedAt: 2,
        currentModelId: 'standard',
        availableModels: [{ id: 'standard', name: 'Standard' }],
      },
    }));
    await publisher.flush();
    expect(session.getMetadataSnapshot().sessionModelsV1?.availableModels.map((model) => model.id)).toEqual([
      'runtime',
    ]);

    await session.updateMetadata(({ acpSessionModelsV1: _removed, ...current }) => current);
    await publisher.flush();

    expect(session.getMetadataSnapshot().sessionModelsV1?.availableModels.map((model) => model.id)).toEqual(['runtime']);
    publisher.dispose();
  });

  it('disposes both subscriptions and prevents later runtime or metadata writes', async () => {
    const source = createSource();
    const session = createSession({} as Metadata);
    const publisher = createSessionRuntimeModelsPublisher({ agentId: 'cursor', session, source });
    source.publish({ currentModelId: 'runtime', models: [{ id: 'runtime', name: 'Runtime' }] });
    await publisher.flush();
    const writesBeforeDispose = session.updateCount();
    expect(session.listenerCount()).toBe(1);

    publisher.dispose();
    const stoppedPublication = publisher.publishActiveSelection({
      selection: {
        agentTargetKey: 'agent:happier.agent.cursor/cursor',
        providerConnectionId: null,
        modelId: 'runtime',
      },
      activeSelectionV1: {
        v: 1,
        selection: {
          agentTargetKey: 'agent:happier.agent.cursor/cursor',
          providerConnectionId: null,
          modelId: 'runtime',
        },
        source: 'runtime_apply',
        runner: {
          pid: 123,
          processStartTimeMs: 1_000,
        },
      },
      publishActive: async () => undefined,
    });
    await expect(stoppedPublication).rejects.toMatchObject({
      code: 'session_publisher_authority_lost',
      retryable: false,
    });
    expect(session.listenerCount()).toBe(0);
    source.publish({ models: [{ id: 'later', name: 'Later' }] });
    await session.updateMetadata((current) => ({ ...current, custom: 'external' } as Metadata));
    await expect(publisher.flush()).rejects.toMatchObject({
      code: 'session_publisher_authority_lost',
    });

    expect(session.updateCount()).toBe(writesBeforeDispose + 1);
    expect(session.getMetadataSnapshot().sessionModelsV1?.availableModels.map((model) => model.id)).toEqual([
      'runtime',
    ]);
  });

  it('stops new publications and drains a publication already writing metadata', async () => {
    const source = createSource();
    let releaseMetadataWrite!: () => void;
    const metadataWriteReleased = new Promise<void>((resolve) => {
      releaseMetadataWrite = resolve;
    });
    let notifyMetadataWriteStarted!: () => void;
    const metadataWriteStarted = new Promise<void>((resolve) => {
      notifyMetadataWriteStarted = resolve;
    });
    const session = createSession({} as Metadata);
    const updateMetadataAsCurrentPublisher =
      session.updateMetadataAsCurrentPublisher;
    session.updateMetadataAsCurrentPublisher = async (updater) => {
      notifyMetadataWriteStarted();
      await metadataWriteReleased;
      await updateMetadataAsCurrentPublisher(updater);
    };
    const publisher = createSessionRuntimeModelsPublisher({ agentId: 'cursor', session, source });

    source.publish({ currentModelId: 'runtime', models: [{ id: 'runtime', name: 'Runtime' }] });
    await metadataWriteStarted;

    let stopped = false;
    const stop = publisher.stopAndDrain().then(() => {
      stopped = true;
    });
    source.publish({ models: [{ id: 'later', name: 'Later' }] });
    await new Promise((resolve) => setImmediate(resolve));
    expect(stopped).toBe(false);

    releaseMetadataWrite();
    await stop;
    await publisher.flush();

    expect(session.getMetadataSnapshot().sessionModelsV1?.availableModels.map((model) => model.id)).toEqual([
      'runtime',
    ]);
  });

  it('saves the running model with the next report after a save failed while the Home was away', async () => {
    const source = createSource();
    const session = createSession({} as Metadata);
    const save = session.updateMetadataAsCurrentPublisher;
    session.updateMetadataAsCurrentPublisher = async () => {
      throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    };
    const publisher = createSessionRuntimeModelsPublisher({ agentId: 'cursor', session, source });
    source.publish({ currentModelId: 'first', models: [{ id: 'first', name: 'First' }] });
    await expect(publisher.flush()).rejects.toMatchObject({ code: 'ECONNREFUSED' });

    session.updateMetadataAsCurrentPublisher = save;
    source.publish({ currentModelId: 'second', models: [{ id: 'second', name: 'Second' }] });
    await publisher.flush();
    expect(session.getMetadataSnapshot().sessionModelsV1).toMatchObject({ currentModelId: 'second' });
    const publishActive = vi.fn(async () => {});
    await publisher.publishActiveSelection({ activeSelectionV1: null, publishActive,
      selection: { agentTargetKey: 'agent:happier.agent.cursor/cursor', providerConnectionId: null, modelId: 'second' } });
    expect(publishActive).toHaveBeenCalledOnce();
    await publisher.stopAndDrain();
  });

  it('stops runtime readback publication after exact publisher authority is lost', async () => {
    const source = createSource();
    const session = createSession({} as Metadata);
    let publicationAttempts = 0;
    session.updateMetadataAsCurrentPublisher = async () => {
      publicationAttempts += 1;
      throw Object.assign(new Error('publisher superseded'), {
        code: 'session_publisher_authority_lost' as const,
        retryable: false as const,
      });
    };
    const publisher = createSessionRuntimeModelsPublisher({
      agentId: 'cursor',
      session,
      source,
    });
    const unhandledRejections: unknown[] = [];
    const onUnhandledRejection = (error: unknown) => {
      unhandledRejections.push(error);
    };
    process.on('unhandledRejection', onUnhandledRejection);

    try {
      source.publish({
        currentModelId: 'runtime',
        models: [{ id: 'runtime', name: 'Runtime' }],
      });
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandledRejections).toEqual([]);
      await expect(publisher.flush()).rejects.toMatchObject({
        code: 'session_publisher_authority_lost',
        retryable: false,
      });
      expect(publicationAttempts).toBe(1);
      expect(session.listenerCount()).toBe(0);

      source.publish({
        currentModelId: 'later',
        models: [{ id: 'later', name: 'Later' }],
      });
      await session.updateMetadata((current) => ({
        ...current,
        custom: 'external',
      } as Metadata));
      await expect(publisher.flush()).rejects.toMatchObject({
        code: 'session_publisher_authority_lost',
      });
      expect(publicationAttempts).toBe(1);
    } finally {
      process.off('unhandledRejection', onUnhandledRejection);
    }
  });

  it('never relabels, merges, or restores another Agent model catalog', async () => {
    const source = createSource();
    const session = createSession({
      sessionModelsV1: {
        v: 1,
        agentId: 'stale-agent',
        updatedAt: 1,
        currentModelId: 'stale-canonical',
        availableModels: [{ id: 'stale-canonical', name: 'Stale canonical' }],
      },
      acpSessionModelsV1: {
        v: 1,
        agentId: 'stale-agent',
        updatedAt: 2,
        currentModelId: 'stale-legacy',
        availableModels: [{ id: 'stale-legacy', name: 'Stale legacy' }],
      },
    } as Metadata);
    const publisher = createSessionRuntimeModelsPublisher({
      agentId: 'cursor',
      session,
      source,
    });

    await publisher.flush();
    expect(session.getMetadataSnapshot().sessionModelsV1).toBeUndefined();

    source.publish({
      currentModelId: 'runtime',
      models: [{ id: 'runtime', name: 'Runtime' }],
    });
    await publisher.flush();
    expect(session.getMetadataSnapshot().sessionModelsV1).toMatchObject({
      agentId: 'cursor',
      currentModelId: 'runtime',
      availableModels: [{ id: 'runtime', name: 'Runtime' }],
    });

    source.publish({ models: null });
    await publisher.flush();
    expect(session.getMetadataSnapshot().sessionModelsV1).toMatchObject({
      agentId: 'cursor', availableModels: [{ id: 'runtime', name: 'Runtime' }],
    });
    publisher.dispose();
  });

  it.each([
    ['current facts over a retained catalog (observedAt 0)', 0],
    ['a timestamped runtime catalog', 5],
  ])('writes nothing for unrelated metadata updates once its catalog is stored: %s', async (_label, observedAt) => {
    // The session holds the owner compatibility view, as the real client does after each
    // commit: owner-schema key order plus predecessor write aliases this publisher never writes.
    const storedView = (metadata: Metadata): Metadata => {
      const owner = createSessionOwnerMetadataV1({ metadata });
      if (!owner.ok) throw new Error('fixture metadata must be owner-admissible');
      return projectSessionOwnerCompatibilityViewV1({
        sharedMetadata: projectSessionSharedMetadataV1({ metadata: metadata as never, agentState: null }),
        ownerMetadata: owner.ownerMetadata,
      }) as unknown as Metadata;
    };
    const session = createSession(storedView(createTestMetadata({ sessionModelsV1: {
      v: 1, agentId: 'claude', updatedAt: 1, currentModelId: 'opus',
      availableModels: [{ id: 'opus', name: 'Opus' }, { id: 'sonnet', name: 'Sonnet' }],
    } })));
    const updateAsPublisher = session.updateMetadataAsCurrentPublisher;
    session.updateMetadataAsCurrentPublisher = async (updater) =>
      updateAsPublisher((current) => storedView(updater(current)));
    // Boxed: assigned inside the `on` override, which control-flow narrowing cannot see.
    const metadataListener: { current: (() => void) | null } = { current: null };
    const on = session.on;
    session.on = function (event: string, listener: () => void) {
      if (event === 'metadata-updated') metadataListener.current = listener;
      return on.call(this, event, listener);
    };
    const source = createSource();
    source.publish({ observedAt, currentModelId: 'opus', models: [
      { id: 'opus', name: 'Opus', description: 'Largest', contextWindowTokens: 200_000,
        modelOptions: [{ id: 'reasoning_effort', name: 'Effort', type: 'select', currentValue: 'high',
          options: [{ value: 'high', name: 'High' }] }] },
      { id: 'sonnet', name: 'Sonnet', description: 'Balanced', contextWindowTokens: 200_000 },
    ] });
    const publisher = createSessionRuntimeModelsPublisher({ agentId: 'claude', agentTargetKey: 'backend:claude',
      runnerProcessIdentity: { pid: 7, processStartTimeMs: 1 }, session, source });
    try {
      await publisher.flush();
      const startupWrites = session.updateCount();
      expect(session.getMetadataSnapshot().sessionModelsV1).toMatchObject({ currentModelId: 'opus', provider: 'claude' });
      // Pending-queue changes, lifecycle and other producers all emit `metadata-updated`.
      for (let unrelated = 0; unrelated < 5; unrelated += 1) {
        metadataListener.current?.();
        await publisher.flush();
      }
      expect({ startupWrites, writesAfterUnrelatedUpdates: session.updateCount() - startupWrites })
        .toEqual({ startupWrites: 1, writesAfterUnrelatedUpdates: 0 });
    } finally { publisher.dispose(); }
  });
});
