import { describe, expect, it } from 'vitest';
import { SessionModelSelectionV1Schema } from '@happier-dev/protocol/providers/model-selection';
import { SessionModelSelectionSchema } from '@happier-dev/protocol/providers/selection/v2';

import { resolveSessionStartModelSelection } from './resolveSessionStartModelSelection';

describe('resolveSessionStartModelSelection', () => {
  it('retains the qualified Agent identity for a managed Provider binding', () => {
    const identity = { pluginId: 'qa.row120610.agent', localId: 'agent' };
    const selection = SessionModelSelectionSchema.parse({
      v: 2,
      updatedAt: 30,
      ref: {
        source: 'account_provider_connection',
        agentTargetKey: 'agent:qa.row120610.agent/agent',
        providerConnectionId: 'pc_gateway',
        modelId: 'row10-dummy-tool',
      },
    });

    expect(resolveSessionStartModelSelection({
      backendTarget: { kind: 'agent', identity },
      canonicalSelection: selection,
    })).toEqual(selection);
    expect(() => resolveSessionStartModelSelection({
      backendTarget: { kind: 'agent', identity: { ...identity, localId: 'different-agent' } },
      canonicalSelection: selection,
    })).toThrowError(expect.objectContaining({ code: 'model_selection_agent_target_mismatch' }));
  });

  it.each(['qa-a-acp-alpha', 'qa-c-exact-args'])('retains the admitted Custom ACP definition %s at model ingress', (definitionId) => {
    const target = {
      kind: 'agent' as const,
      identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' },
      definitionId,
    };
    const selection = SessionModelSelectionV1Schema.parse({
      v: 1,
      updatedAt: 30,
      ref: {
        agentTargetKey: `agent:happier.agent.custom-acp/custom-acp:definition:${definitionId}`,
        providerConnectionId: null,
        modelId: 'ollama/qwen2.5:3b',
      },
    });
    expect(resolveSessionStartModelSelection({ backendTarget: target, canonicalSelection: selection })).toEqual(selection);
    expect(resolveSessionStartModelSelection({ backendTarget: target, legacyModelId: 'ollama/qwen2.5:3b', nowMs: 30 })).toEqual(selection);
    expect(() => resolveSessionStartModelSelection({
      backendTarget: { ...target, definitionId: 'another-definition' },
      canonicalSelection: selection,
    })).toThrowError(expect.objectContaining({ code: 'model_selection_agent_target_mismatch' }));
  });

  it('retains a typed Team source and its exact revision before native runtime admission', () => {
    const selection = { v: 2 as const, updatedAt: 12, ref: { source: 'team_resource' as const,
      agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'team-model', resourceId: 'resource',
      teamId: 'team', expectedResourceRevision: 7, deliveryMode: 'brokered' as const } };
    expect(resolveSessionStartModelSelection({ backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      canonicalSelection: selection, legacyModelId: 'ignored-native' })).toEqual(selection);
  });

  it('binds separate model and provider-connection flags into one structured selection', () => {
    expect(resolveSessionStartModelSelection({
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      legacyModelId: 'model-a',
      providerConnectionId: 'pc_work',
      nowMs: 123,
    })).toEqual({
      v: 1,
      updatedAt: 123,
      ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: 'pc_work', modelId: 'model-a' },
    });
  });
  it('preserves canonical provider identity and literal default for a built-in target', () => {
    const selection = SessionModelSelectionV1Schema.parse({
      v: 1,
      updatedAt: 20,
      ref: {
        agentTargetKey: 'agent:happier.agent.codex/codex',
        providerConnectionId: 'pc_work',
        modelId: 'default',
      },
    });

    expect(resolveSessionStartModelSelection({
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      canonicalSelection: selection,
      legacyModelId: 'legacy-native',
      legacyModelUpdatedAt: 10,
    })).toEqual(selection);
  });

  it('validates configured target identity without collapsing it to a built-in id', () => {
    const selection = SessionModelSelectionV1Schema.parse({
      v: 1,
      updatedAt: 30,
      ref: {
        agentTargetKey: 'agent:happier.agent.custom-acp/custom-acp:definition:review-bot',
        providerConnectionId: 'pc_gateway',
        modelId: 'vendor/model',
      },
    });

    expect(resolveSessionStartModelSelection({
      backendTarget: { kind: 'configuredAcpBackend', backendId: 'review-bot' },
      canonicalSelection: selection,
    })).toEqual(selection);
  });

  it('refuses canonical selections for another target', () => {
    const selection = SessionModelSelectionV1Schema.parse({
      v: 1,
      updatedAt: 30,
      ref: {
        agentTargetKey: 'agent:happier.agent.claude/claude',
        providerConnectionId: 'pc_gateway',
        modelId: 'vendor/model',
      },
    });

    expect(() => resolveSessionStartModelSelection({
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      canonicalSelection: selection,
    })).toThrowError(expect.objectContaining({ code: 'model_selection_agent_target_mismatch' }));
  });

  it('keeps legacy native input read-only and treats legacy default as reset', () => {
    expect(resolveSessionStartModelSelection({
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      legacyModelId: 'native-model',
      legacyModelUpdatedAt: 40,
    })).toEqual({
      v: 1,
      updatedAt: 40,
      ref: {
        agentTargetKey: 'agent:happier.agent.codex/codex',
        providerConnectionId: null,
        modelId: 'native-model',
      },
    });
    expect(resolveSessionStartModelSelection({
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      legacyModelId: 'default',
      legacyModelUpdatedAt: 41,
    })).toBeUndefined();
  });

  it('uses a profile preference only when no explicit canonical or legacy model input exists', () => {
    const preferred = SessionModelSelectionV1Schema.parse({
      v: 1, updatedAt: 10,
      ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: 'pc_profile', modelId: 'profile-model' },
    });
    expect(resolveSessionStartModelSelection({
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      fallbackSelection: preferred,
    })).toEqual(preferred);
    expect(resolveSessionStartModelSelection({
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      fallbackSelection: preferred,
      legacyModelId: 'explicit-model',
      nowMs: 20,
    })?.ref).toMatchObject({ providerConnectionId: null, modelId: 'explicit-model' });
    expect(resolveSessionStartModelSelection({
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      fallbackSelection: preferred,
      legacyModelId: 'default',
    })).toBeUndefined();
  });
});
