import { describe, expect, it } from 'vitest';

import {
  isProviderBoundSessionMetadata,
  resolveAmbientConnectedAccountModelForModelIntent,
  resolveAmbientProviderConnectionForModelIntent,
  resolveModelSelectionIntentFromSessionMetadata,
  resolveSessionModelSelectionFromMetadata,
  readSessionModelSelectionV2FromMetadata,
} from './metadataReaders.js';

describe('isProviderBoundSessionMetadata', () => {
  function intent(selection: unknown): Record<string, unknown> {
    return { modelSelectionIntentV1: { v: 1, updatedAt: 4, selection } };
  }

  it('reports a canonical intent that names a Provider connection', () => {
    expect(isProviderBoundSessionMetadata(intent({
      agentTargetKey: 'backend:codex',
      providerConnectionId: 'pc_work',
      modelId: 'provider-model',
    }))).toBe(true);
  });

  it('keeps a current Account Provider intent bound without its retired V1 carrier', () => {
    expect(isProviderBoundSessionMetadata({
      modelSelectionIntentV2: { v: 2, updatedAt: 12, ref: {
        source: 'account_provider_connection', agentTargetKey: 'backend:codex',
        providerConnectionId: 'pc_work', modelId: 'provider-model',
      } },
    })).toBe(true);
  });

  it('uses the current V2 source instead of a stale V1 Provider intent', () => {
    for (const { ref, bound } of [
      { ref: { source: 'native', agentTargetKey: 'backend:codex', modelId: 'model' }, bound: false },
      { ref: { source: 'team_resource', agentTargetKey: 'backend:codex', modelId: 'model',
        resourceId: 'resource', teamId: 'team', expectedResourceRevision: 1, deliveryMode: 'brokered' }, bound: true },
    ]) {
      expect(isProviderBoundSessionMetadata({
        ...intent({ agentTargetKey: 'backend:codex', providerConnectionId: 'pc_old', modelId: 'old' }),
        modelSelectionIntentV2: { v: 2, updatedAt: 12, ref },
      })).toBe(bound);
    }
    expect(isProviderBoundSessionMetadata({
      modelSelectionIntentV2: { ref: { source: 'account_provider_connection', providerConnectionId: 'pc_work' } },
    })).toBe(true);
  });

  it('does not report a native selection, a cleared intent, or absent metadata', () => {
    expect(isProviderBoundSessionMetadata(intent({
      agentTargetKey: 'backend:codex',
      providerConnectionId: null,
      modelId: 'gpt-5',
    }))).toBe(false);
    expect(isProviderBoundSessionMetadata(intent(null))).toBe(false);
    expect(isProviderBoundSessionMetadata({ flavor: 'codex' })).toBe(false);
    expect(isProviderBoundSessionMetadata(null)).toBe(false);
  });

  it('ignores the legacy override carrier, which cannot express a connection', () => {
    expect(isProviderBoundSessionMetadata({
      modelOverrideV1: { v: 1, updatedAt: 9, modelId: 'legacy-native' },
    })).toBe(false);
  });

  it('stays bound when a newer legacy override sits beside a Provider-bound canonical intent', () => {
    // The shared effective-source rule gives a Provider-bound canonical
    // selection priority over any legacy override however recent, so the
    // key-free read agrees with the target-keyed resolver.
    expect(isProviderBoundSessionMetadata({
      ...intent({
        agentTargetKey: 'backend:codex',
        providerConnectionId: 'pc_work',
        modelId: 'provider-model',
      }),
      modelOverrideV1: { v: 1, updatedAt: 99, modelId: 'legacy-native' },
    })).toBe(true);
  });

  it('fails closed on a malformed intent that still declares a connection', () => {
    expect(isProviderBoundSessionMetadata({
      modelSelectionIntentV1: { selection: { providerConnectionId: 'pc_work' } },
    })).toBe(true);
  });
});

describe('resolveModelSelectionIntentFromSessionMetadata', () => {
  it('reads an exact Team V2 intent without fabricating a Provider connection', () => {
    expect(readSessionModelSelectionV2FromMetadata({
      modelSelectionIntentV2: {
        v: 2,
        updatedAt: 12,
        ref: {
          source: 'team_resource', resourceId: 'resource-1', teamId: 'team-1',
          expectedResourceRevision: 4, deliveryMode: 'brokered',
          agentTargetKey: 'backend:codex', modelId: 'model-1',
        },
      },
    })?.ref).toMatchObject({ source: 'team_resource', teamId: 'team-1', expectedResourceRevision: 4 });
  });
  it('normalizes legacy input only after the exact target is supplied', () => {
    expect(resolveModelSelectionIntentFromSessionMetadata({
      modelOverrideV1: { v: 1, updatedAt: 4, modelId: 'legacy-native' },
    }, 'backend:codex')).toEqual({
      v: 1,
      updatedAt: 4,
      selection: {
        agentTargetKey: 'backend:codex',
        providerConnectionId: null,
        modelId: 'legacy-native',
      },
    });
  });

  it('resolves a 0.2 Session model override under the canonical Agent key', () => {
    // Exact artifact from 0.2's own writer: `buildModelOverrideV1` in
    // ../0.2 packages/protocol dist (HEAD ff95c165, source commit a928b794).
    // 0.2 Session metadata stores the model unkeyed; 0.3 binds it to the
    // Session's canonical target when it reads it.
    const released02Metadata = {
      flavor: 'claude',
      modelOverrideV1: { v: 1, updatedAt: 1760000000000, modelId: 'claude-sonnet-4-5' },
    };
    expect(resolveModelSelectionIntentFromSessionMetadata(
      released02Metadata,
      'agent:happier.agent.claude/claude',
    )).toEqual({
      v: 1,
      updatedAt: 1760000000000,
      selection: {
        agentTargetKey: 'agent:happier.agent.claude/claude',
        providerConnectionId: null,
        modelId: 'claude-sonnet-4-5',
      },
    });
  });

  it('refuses a canonical selection for another target', () => {
    expect(() => resolveModelSelectionIntentFromSessionMetadata({
      modelSelectionIntentV1: {
        v: 1,
        updatedAt: 4,
        selection: {
          agentTargetKey: 'backend:claude',
          providerConnectionId: 'pc_work',
          modelId: 'provider-model',
        },
      },
    }, 'backend:codex')).toThrowError(expect.objectContaining({
      code: 'model_selection_agent_target_mismatch',
    }));
  });
});

describe('resolveSessionModelSelectionFromMetadata', () => {
  it('preserves a newer deployed override while keeping the effective V2 native choice source-bound', () => {
    const selection = { v: 2, updatedAt: 7, ref: {
      source: 'native', agentTargetKey: 'backend:codex', modelId: 'same-model',
    } };
    expect(resolveSessionModelSelectionFromMetadata({ modelSelectionIntentV2: selection,
      modelOverrideV1: { v: 1, modelId: 'same-model', updatedAt: 6 },
    }, 'backend:codex')).toEqual(selection);
    expect(resolveSessionModelSelectionFromMetadata({ modelSelectionIntentV2: selection,
      modelOverrideV1: { v: 1, modelId: 'same-model', updatedAt: 999 },
    }, 'backend:codex')).toEqual({ v: 1, updatedAt: 999, ref: {
      agentTargetKey: 'backend:codex', providerConnectionId: null, modelId: 'same-model',
    } });
  });

  it.each([
    { source: 'native', modelId: 'native-model' },
    { source: 'account_provider_connection', providerConnectionId: 'pc_work', modelId: 'account-model' },
    { source: 'team_resource', teamId: 'team', resourceId: 'resource', expectedResourceRevision: 2,
      deliveryMode: 'vendor-native', modelId: 'team-model' },
  ])('retains $source instead of a stale V1 carrier', ref => {
    const selection = { v: 2, updatedAt: 12, ref: { ...ref, agentTargetKey: 'backend:codex' } };
    expect(resolveSessionModelSelectionFromMetadata({ modelSelectionIntentV2: selection,
      modelSelectionIntentV1: { v: 1, updatedAt: 99, selection: { agentTargetKey: 'backend:codex',
        providerConnectionId: null, modelId: 'old-native' } },
    }, 'backend:codex')).toEqual(selection);
  });

  it('retains deployed V1 metadata and refuses corrupted or differently targeted current selections', () => {
    const ref = { agentTargetKey: 'backend:codex', providerConnectionId: null, modelId: 'native-model' };
    const metadata = { modelSelectionIntentV1: { v: 1, updatedAt: 9, selection: ref } };
    expect(resolveSessionModelSelectionFromMetadata(metadata, ref.agentTargetKey))
      .toEqual({ v: 1, updatedAt: 9, ref });
    expect(() => resolveSessionModelSelectionFromMetadata({ ...metadata, modelSelectionIntentV2: {} }, ref.agentTargetKey))
      .toThrow(expect.objectContaining({ code: 'model_selection_session_provider_state_unreadable' }));
    expect(() => resolveSessionModelSelectionFromMetadata({ modelSelectionIntentV2: {
      v: 2, updatedAt: 12, ref: { source: 'native', agentTargetKey: 'backend:claude', modelId: 'other' },
    } }, ref.agentTargetKey)).toThrow(expect.objectContaining({ code: 'model_selection_agent_target_mismatch' }));
  });
});

it('keeps the Connected Account for another model id, but not for a reset or another Agent', () => {
  const ref = { source: 'connected_account' as const, agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'model',
    purpose: { consumer: { pluginId: 'acme.gateway', localId: 'gateway' }, purpose: 'upstream' }, endpointTemplateId: 'api' };
  const metadata = { modelSelectionIntentV2: { v: 2, updatedAt: 1, ref } };
  expect(resolveAmbientConnectedAccountModelForModelIntent(metadata, ref.agentTargetKey, 'next')).toEqual({ ...ref, modelId: 'next' });
  expect(resolveAmbientConnectedAccountModelForModelIntent(metadata, ref.agentTargetKey, 'default')).toBeNull();
  expect(resolveAmbientConnectedAccountModelForModelIntent(metadata, 'agent:happier.agent.claude/claude', 'next')).toBeNull();
});

describe('resolveAmbientProviderConnectionForModelIntent', () => {
  const validBinding = {
    v: 1,
    connectionId: 'pc_active',
    contributionKey: null,
    connectionRevision: 1,
    model: { id: 'active-model', name: 'Active model' },
    protocol: 'openai-responses',
    materialization: 'engineConfig',
    compatibilityFingerprint: 'compatibility:v1:active',
    bindingSecurityFingerprint: 'binding-security:v1:active',
    displaySnapshot: {
      providerName: 'Gateway',
      connectionName: 'Active',
      connectionRole: 'named',
      connectionDisplayNameMode: 'custom',
    },
  } as const;

  it('answers an active Session from its applied binding and an absent binding as native', () => {
    expect(resolveAmbientProviderConnectionForModelIntent({
      metadata: { flavor: 'codex', providerBindingV1: validBinding },
      agentTargetKey: 'backend:codex',
      sessionActive: true,
    })).toEqual({ status: 'resolved', providerConnectionId: 'pc_active' });
    expect(resolveAmbientProviderConnectionForModelIntent({
      metadata: { flavor: 'codex' },
      agentTargetKey: 'backend:codex',
      sessionActive: true,
    })).toEqual({ status: 'resolved', providerConnectionId: null });
  });

  it('refuses an active Session whose applied binding is present but unreadable', () => {
    expect(resolveAmbientProviderConnectionForModelIntent({
      metadata: {
        flavor: 'codex',
        providerBindingV1: { ...validBinding, connectionRevision: 'not-a-number' },
      },
      agentTargetKey: 'backend:codex',
      sessionActive: true,
    })).toEqual({
      status: 'unreadable',
      code: 'model_selection_session_provider_state_unreadable',
    });
  });

  it('answers an inactive Session from its persisted intent and an absent intent as native', () => {
    expect(resolveAmbientProviderConnectionForModelIntent({
      metadata: {
        flavor: 'codex',
        modelSelectionIntentV1: {
          v: 1,
          updatedAt: 10,
          selection: {
            agentTargetKey: 'backend:codex',
            providerConnectionId: 'pc_persisted',
            modelId: 'persisted-model',
          },
        },
      },
      agentTargetKey: 'backend:codex',
      sessionActive: false,
    })).toEqual({ status: 'resolved', providerConnectionId: 'pc_persisted' });
    expect(resolveAmbientProviderConnectionForModelIntent({
      metadata: { flavor: 'codex' },
      agentTargetKey: 'backend:codex',
      sessionActive: false,
    })).toEqual({ status: 'resolved', providerConnectionId: null });
  });

  it('uses the current Account Provider source for an inactive model-only edit', () => {
    expect(resolveAmbientProviderConnectionForModelIntent({
      metadata: {
        modelSelectionIntentV2: { v: 2, updatedAt: 12, ref: {
          source: 'account_provider_connection', agentTargetKey: 'backend:codex',
          providerConnectionId: 'pc_persisted', modelId: 'persisted-model',
        } },
      },
      agentTargetKey: 'backend:codex', sessionActive: false,
    })).toEqual({ status: 'resolved', providerConnectionId: 'pc_persisted' });
  });

  it('refuses malformed or differently targeted V2 intent without falling back to V1', () => {
    for (const ref of [
      { source: 'account_provider_connection', providerConnectionId: 'pc_work' },
      { source: 'native', agentTargetKey: 'backend:claude', modelId: 'model' },
    ]) {
      expect(resolveAmbientProviderConnectionForModelIntent({
        metadata: {
          modelSelectionIntentV2: { v: 2, updatedAt: 12, ref },
          modelOverrideV1: { v: 1, updatedAt: 99, modelId: 'legacy-native' },
        },
        agentTargetKey: 'backend:codex', sessionActive: false,
      })).toEqual({ status: 'unreadable', code: 'model_selection_session_provider_state_unreadable' });
    }
  });

  it('refuses an inactive Session whose canonical intent is present but unreadable', () => {
    expect(resolveAmbientProviderConnectionForModelIntent({
      metadata: {
        flavor: 'codex',
        modelSelectionIntentV1: { selection: { providerConnectionId: 'pc_work' } },
      },
      agentTargetKey: 'backend:codex',
      sessionActive: false,
    })).toEqual({
      status: 'unreadable',
      code: 'model_selection_session_provider_state_unreadable',
    });
  });

  it('does not let a corrupted canonical intent fall back to the legacy override', () => {
    // The Protocol precedence owner reports `invalid` rather than reinterpreting
    // the deployed carrier, and the ambient reader must not soften that.
    expect(resolveAmbientProviderConnectionForModelIntent({
      metadata: {
        flavor: 'codex',
        modelSelectionIntentV1: { v: 2, selection: 'nonsense' },
        modelOverrideV1: { v: 1, updatedAt: 99, modelId: 'legacy-native' },
      },
      agentTargetKey: 'backend:codex',
      sessionActive: false,
    })).toEqual({
      status: 'unreadable',
      code: 'model_selection_session_provider_state_unreadable',
    });
  });
});
