import { describe, expect, it } from 'vitest';

import { evaluateNativeForkEligibility } from './nativeForkEligibility.js';

const declaration = { open: ['fork'] as const };
const latest = { type: 'latest' } as const;
const codex = { agentId: 'codex', sessionCapabilities: declaration, forkPoint: latest };
const route = (agentId: string, groupId: string, appliedProfileId?: string) => ({
  agentId,
  connectedServices: { v: 2 as const, bindingsByServiceId: {
    'happier.agent.codex/openai-codex': { source: 'connected' as const, selection: 'group' as const, groupId,
      ...(appliedProfileId ? { appliedProfileId } : {}) },
  } },
});

describe('evaluateNativeForkEligibility', () => {
  it('selects native conversation fork and gives an exact-cutoff reason', () => {
    const input = { ...codex, metadata: { flavor: 'codex', codexBackendMode: 'appServer' } };
    expect(evaluateNativeForkEligibility(input)).toEqual({ strategy: 'native', route: 'open', fallback: null });
    expect(evaluateNativeForkEligibility({ ...input, forkPoint: { type: 'seq', upToSeqInclusive: 2 } }))
      .toEqual({ strategy: 'replay', reason: 'agent_conversation_only' });
  });

  it('selects a registered-surface route only for an admitted native Action intent', () => {
    const input = {
      ...codex,
      metadata: {},
      sessionCapabilities: { open: ['create', 'resume'] as const },
    };
    for (const requestedStrategy of ['auto', 'native', 'provider_native'] as const) {
      expect(evaluateNativeForkEligibility({
        ...input,
        action: { requestedStrategy, inPlaceWorkspace: false },
      })).toEqual({ strategy: 'native', route: 'surface' });
    }
    expect(evaluateNativeForkEligibility({
      ...input,
      action: { requestedStrategy: 'replay', inPlaceWorkspace: false },
    }).strategy).toBe('replay');
    expect(evaluateNativeForkEligibility({
      ...input,
      agentId: null,
      action: { requestedStrategy: 'provider_native', inPlaceWorkspace: false },
    }).strategy).toBe('replay');
  });

  it('honors runtime-published cutoff capabilities', () => {
    const input = { ...codex, agentId: 'opencode', forkPoint: { type: 'seq' as const, upToSeqInclusive: 2 } };
    expect(evaluateNativeForkEligibility({ ...input, metadata: {
      agentRuntimeCapabilitiesV1: { sessionCapabilities: { sessionFork: { conversation: 'supported', fromMessage: 'supported' } } },
    } })).toEqual({ strategy: 'native', route: 'open', fallback: null });
    expect(evaluateNativeForkEligibility({ ...input, metadata: {
      agentRuntimeCapabilitiesV1: { sessionCapabilities: { sessionFork: { conversation: 'unsupported', fromMessage: 'unsupported' } } },
    } })).toEqual({ strategy: 'replay', reason: 'agent_unsupported' });
  });

  it('selects Replay for a Provider-bound parent or an incompatible managed workspace', () => {
    expect(evaluateNativeForkEligibility({ ...codex, metadata: {
      modelSelectionIntentV1: { v: 1, updatedAt: 1, selection: {
        agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: 'provider-connection', modelId: 'gpt-5',
      } },
    } })).toEqual({ strategy: 'replay', reason: 'provider_bound' });
    expect(evaluateNativeForkEligibility({
      ...codex, sessionCapabilities: { ...declaration, forkWorkspace: 'source' },
      metadata: { sessionDirectoryV1: { v: 1, kind: 'managed' } },
    })).toEqual({ strategy: 'replay', reason: 'workspace' });
  });

  it('compares the admitted Agent and logical pool, regardless of the applied member', () => {
    const input = { ...codex, metadata: {}, run: {
      parent: route('codex', 'pool', 'old-member'),
      child: route('happier.agent.codex/codex', 'pool', 'new-member'),
      workspaceMatches: true,
    } };
    expect(evaluateNativeForkEligibility(input)).toEqual({ strategy: 'native', route: 'open', fallback: null });
    expect(evaluateNativeForkEligibility({ ...input, run: { ...input.run, child: route('codex', 'other-pool') } }))
      .toEqual({ strategy: 'replay', reason: 'child_route_changed' });
    expect(evaluateNativeForkEligibility({ ...input, run: { ...input.run, child: route('other.agent/codex', 'pool') } }))
      .toEqual({ strategy: 'replay', reason: 'child_route_changed' });
    expect(evaluateNativeForkEligibility({ ...input, metadata: { codexBackendMode: 'acp' } }))
      .toEqual({ strategy: 'replay', reason: 'agent_unsupported' });
    expect(evaluateNativeForkEligibility({ ...input, run: { ...input.run, workspaceMatches: false } }))
      .toEqual({ strategy: 'replay', reason: 'workspace' });
  });
});
