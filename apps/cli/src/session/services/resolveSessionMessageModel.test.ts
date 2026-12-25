import { describe, expect, it } from 'vitest';

import { resolveSessionMessageModel } from './resolveSessionMessageModel';
import { SessionModelSelectionV2Schema } from '@happier-dev/protocol/providers/selection/v2';

/** The prompt model selector, read off the canonical resolution that keeps Provider identity. */
const modelIdFor = (
  params: Parameters<typeof resolveSessionMessageModel>[0],
): string => resolveSessionMessageModel(params).modelId;

describe('resolveSessionMessageModel', () => {
  it.each(['model', 'default'])('refuses an explicit retained model ref for another Agent target (%s)', modelId => {
    const ref = { agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: null, modelId };
    expect(() => resolveSessionMessageModel({ metadata: { flavor: 'codex' }, sessionActive: true,
      modelSelectionInput: ref, nowMs: 42 })).toThrowError(expect.objectContaining({ code: 'model_selection_agent_target_unknown' }));
  });

  it.each(['native', 'account_provider_connection', 'team_resource'] as const)(
    'preserves an explicit current V2 %s source on an active prompt', source => {
      const selection = SessionModelSelectionV2Schema.parse({ v: 2, updatedAt: 42, ref: {
        source, agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'model',
        ...(source === 'account_provider_connection' ? { providerConnectionId: 'pc_work' } : {}),
        ...(source === 'team_resource' ? { resourceId: 'resource', teamId: 'team',
          expectedResourceRevision: 2, deliveryMode: 'brokered' } : {}),
      } });
      expect(resolveSessionMessageModel({ metadata: { flavor: 'codex' }, sessionActive: true,
        modelSelectionInput: selection.ref, nowMs: 42 })).toEqual({ modelId: 'model', selection });
    });

  it('carries explicit native Automatic to the prompt without a legacy model override', () => {
    const selection = SessionModelSelectionV2Schema.parse({ v: 2, updatedAt: 42, ref: {
      source: 'native', agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'default' } });
    expect(resolveSessionMessageModel({ metadata: { flavor: 'codex' }, sessionActive: true,
      modelSelectionInput: selection.ref, nowMs: 42 })).toEqual({ modelId: '', selection });
  });

  it('keeps the model of a Session whose own record names its Agent only in the shared part', () => {
    const selection = SessionModelSelectionV2Schema.parse({ v: 2, updatedAt: 42, ref: {
      source: 'native', agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'model' } });
    expect(resolveSessionMessageModel({ sessionActive: false, metadata: { machineId: 'machine-shared', path: '/workspace',
      agentPresentation: { agentId: 'codex' }, modelSelectionIntentV2: selection } })).toEqual({ modelId: 'model', selection });
  });

  it('preserves persisted V2 Team intent for inactive resume', () => {
    const selection = SessionModelSelectionV2Schema.parse({ v: 2, updatedAt: 42, ref: {
      source: 'team_resource', agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'model',
      resourceId: 'resource', teamId: 'team', expectedResourceRevision: 2, deliveryMode: 'brokered',
    } });
    expect(resolveSessionMessageModel({ metadata: { flavor: 'codex', modelSelectionIntentV2: selection },
      sessionActive: false })).toEqual({ modelId: 'model', selection });
  });
  it.each([true, false])('keeps the Session account for a message model named by id alone (active=%s)', sessionActive => {
    const ref = { source: 'connected_account' as const, agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'model',
      purpose: { consumer: { pluginId: 'acme.gateway', localId: 'gateway' }, purpose: 'upstream' }, endpointTemplateId: 'api' };
    const metadata = { flavor: 'codex', modelSelectionIntentV2: { v: 2, updatedAt: 12, ref } };
    expect(resolveSessionMessageModel({ metadata, sessionActive, modelSelectionInput: { modelId: 'next' }, nowMs: 42 }))
      .toEqual({ modelId: 'next', selection: { v: 2, updatedAt: 42, ref: { ...ref, modelId: 'next' } } });
    // Naming "no connection" is the person's own choice of the Agent's sign-in.
    expect(resolveSessionMessageModel({ metadata, sessionActive, nowMs: 42,
      modelSelectionInput: { providerConnectionId: null, modelId: 'next' } }).selection?.ref)
      .toEqual({ agentTargetKey: ref.agentTargetKey, providerConnectionId: null, modelId: 'next' });
  });
  it.each([true, false])('keeps the shared Team account for a message model named by id alone (active=%s)', sessionActive => {
    const ref = { source: 'team_resource' as const, agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'model',
      resourceId: 'resource', teamId: 'team', expectedResourceRevision: 2, deliveryMode: 'brokered' as const };
    const metadata = { flavor: 'codex', modelSelectionIntentV2: { v: 2, updatedAt: 12, ref } };
    expect(resolveSessionMessageModel({ metadata, sessionActive, modelSelectionInput: { modelId: 'next' }, nowMs: 42 }))
      .toEqual({ modelId: 'next', selection: { v: 2, updatedAt: 42, ref: { ...ref, modelId: 'next' } } });
    expect(resolveSessionMessageModel({ metadata, sessionActive, nowMs: 42,
      modelSelectionInput: { providerConnectionId: null, modelId: 'next' } }).selection?.ref)
      .toEqual({ agentTargetKey: ref.agentTargetKey, providerConnectionId: null, modelId: 'next' });
  });
  it.each(['canonical', 'legacy'])('omits a persisted native default on an inactive Session (%s)', shape => {
    const metadata = { flavor: 'codex', ...(shape === 'canonical'
      ? { modelSelectionIntentV1: { v: 1, updatedAt: 20,
          selection: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'default' } } }
      : { modelOverrideV1: { v: 1, updatedAt: 20, modelId: 'default' } }) };
    expect(resolveSessionMessageModel({ metadata, sessionActive: false })).toEqual({ modelId: '', selection: null });
  });
  it('projects a canonical provider-bound session selection to the final prompt model selector', () => {
    expect(modelIdFor({
      metadata: {
        flavor: 'codex',
        modelSelectionIntentV1: {
          v: 1,
          updatedAt: 12,
          selection: {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: 'pc_work',
            modelId: 'provider-model',
          },
        },
      },
    })).toBe('provider-model');
  });

  it('constructs provider identity only after resolving the target and preserves literal default', () => {
    expect(modelIdFor({
      metadata: {
        flavor: 'codex',
        modelSelectionIntentV1: {
          v: 1,
          updatedAt: 1,
          selection: {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: 'pc_work',
            modelId: 'provider-old',
          },
        },
      },
      modelSelectionInput: {
        providerConnectionId: 'pc_work',
        modelId: 'default',
      },
      agentPolicy: 'live',
    })).toBe('default');

    expect(() => modelIdFor({
      metadata: {},
      modelSelectionInput: {
        providerConnectionId: 'pc_work',
        modelId: 'provider-model',
      },
      agentPolicy: 'live',
    })).toThrow(/target.*unavailable/i);

    expect(() => modelIdFor({
      metadata: {
        flavor: 'claude',
        modelSelectionIntentV1: {
          v: 1,
          updatedAt: 1,
          selection: {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: 'pc_work',
            modelId: 'provider-model',
          },
        },
      },
    })).toThrow(/target mismatch/i);
  });

  it('retains provider identity for the structured per-message transport', () => {
    expect(resolveSessionMessageModel({
      metadata: {
        flavor: 'codex',
        modelSelectionIntentV1: {
          v: 1,
          updatedAt: 7,
          selection: {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: 'pc_work',
            modelId: 'provider-old',
          },
        },
      },
      modelSelectionInput: {
        providerConnectionId: 'pc_work',
        modelId: 'default',
      },
      agentPolicy: 'live',
      nowMs: 42,
    })).toEqual({
      modelId: 'default',
      selection: {
        v: 1,
        updatedAt: 42,
        ref: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: 'pc_work',
          modelId: 'default',
        },
      },
    });
  });

  it('inherits omitted active Provider identity from launch facts instead of a pending restart intent', () => {
    expect(resolveSessionMessageModel({
      metadata: {
        flavor: 'codex',
        providerBindingV1: {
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
        },
        modelSelectionIntentV1: {
          v: 1,
          updatedAt: 8,
          selection: {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: 'pc_pending',
            modelId: 'pending-restart-model',
          },
        },
      },
      sessionActive: true,
      modelSelectionInput: { modelId: 'per-message-model' },
      nowMs: 42,
    }).selection?.ref).toEqual({
      agentTargetKey: 'agent:happier.agent.codex/codex',
      providerConnectionId: 'pc_active',
      modelId: 'per-message-model',
    });
  });

  it('does not resubmit a pending restart intent on an ordinary active prompt', () => {
    const metadata = {
      flavor: 'codex',
      providerBindingV1: {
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
      },
      modelSelectionIntentV1: {
        v: 1,
        updatedAt: 8,
        selection: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: 'pc_pending',
          modelId: 'pending-restart-model',
        },
      },
    } as const;

    expect(resolveSessionMessageModel({
      metadata,
      sessionActive: true,
    })).toEqual({
      modelId: '',
      selection: null,
    });
    expect(resolveSessionMessageModel({
      metadata,
      sessionActive: false,
    }).selection?.ref).toMatchObject({
      providerConnectionId: 'pc_pending',
      modelId: 'pending-restart-model',
    });
  });

  it('preserves source transitions for the exact prompt-custody coordinator', () => {
    const providerMetadata = {
      flavor: 'codex',
      modelSelectionIntentV1: {
        v: 1,
        updatedAt: 1,
        selection: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: 'pc_a',
          modelId: 'provider-old',
        },
      },
    } as const;
    expect(resolveSessionMessageModel({
      metadata: providerMetadata,
      modelSelectionInput: { providerConnectionId: 'pc_b', modelId: 'default' },
      agentPolicy: 'live',
      nowMs: 10,
    }).selection?.ref).toMatchObject({
      providerConnectionId: 'pc_b',
      modelId: 'default',
    });
    expect(resolveSessionMessageModel({
      metadata: { flavor: 'codex' },
      modelSelectionInput: { providerConnectionId: 'pc_a', modelId: 'provider-model' },
      agentPolicy: 'live',
      nowMs: 11,
    }).selection?.ref).toMatchObject({
      providerConnectionId: 'pc_a',
      modelId: 'provider-model',
    });
    expect(modelIdFor({
      metadata: providerMetadata,
      modelSelectionInput: { modelId: 'default' },
      agentPolicy: 'live',
    })).toBe('');
  });

  it('delegates same-connection policy to the exact prompt-custody coordinator', () => {
    expect(modelIdFor({
      metadata: {
        flavor: 'codex',
        modelSelectionIntentV1: {
          v: 1,
          updatedAt: 1,
          selection: {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: 'pc_a',
            modelId: 'provider-old',
          },
        },
      },
      modelSelectionInput: { providerConnectionId: 'pc_a', modelId: 'provider-next' },
      agentPolicy: 'restart_session',
    })).toBe('provider-next');
  });

  it('refuses provider identity without a concrete model and preserves native reset semantics', () => {
    expect(() => modelIdFor({
      metadata: { flavor: 'codex' },
      modelSelectionInput: {
        providerConnectionId: 'pc_work',
        modelId: null,
      },
      agentPolicy: 'live',
    })).toThrow(/concrete model/i);
    expect(resolveSessionMessageModel({
      metadata: { flavor: 'codex' },
      modelSelectionInput: { providerConnectionId: null, modelId: 'default' },
      agentPolicy: 'unsupported',
    })).toEqual({ modelId: '', selection: null });
    expect(resolveSessionMessageModel({
      metadata: { flavor: 'codex' },
      modelSelectionInput: { providerConnectionId: null, modelId: null },
      agentPolicy: 'unsupported',
    })).toEqual({ modelId: '', selection: null });
  });

  it('keeps the deployed bare override as compatibility-only input', () => {
    expect(modelIdFor({
      metadata: { flavor: 'codex' },
      legacyModelOverride: 'legacy-native',
    })).toBe('legacy-native');
    expect(modelIdFor({
      metadata: { flavor: 'codex' },
      legacyModelOverride: null,
    })).toBe('');
  });

  it('refuses an omitted-connection prompt when the active binding is unreadable', () => {
    // A corrupted applied binding is not evidence of a native runner. Inferring
    // native here would send the prompt to the Agent's own catalog under a
    // model id the Session never authorized for it.
    expect(() => resolveSessionMessageModel({
        metadata: {
            flavor: 'codex',
            providerBindingV1: {
                v: 1,
                connectionId: 'pc_active',
                contributionKey: null,
                connectionRevision: 'not-a-number',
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
            },
        },
        sessionActive: true,
        modelSelectionInput: { modelId: 'per-message-model' },
        nowMs: 42,
    })).toThrowError(expect.objectContaining({
        code: 'model_selection_session_provider_state_unreadable',
    }));
  });

  it('refuses an omitted-connection prompt when the persisted intent is unreadable', () => {
    expect(() => resolveSessionMessageModel({
        metadata: {
            flavor: 'codex',
            modelSelectionIntentV1: { selection: { providerConnectionId: 'pc_work' } },
        },
        sessionActive: false,
        modelSelectionInput: { modelId: 'per-message-model' },
        nowMs: 42,
    })).toThrowError(expect.objectContaining({
        code: 'model_selection_session_provider_state_unreadable',
    }));
  });

  it('still honours an explicitly named connection over unreadable ambient state', () => {
    // An explicit choice never consults ambient state, so corruption elsewhere
    // in the Session must not block the caller's own complete selection.
    expect(resolveSessionMessageModel({
        metadata: {
            flavor: 'codex',
            modelSelectionIntentV1: { selection: { providerConnectionId: 'pc_work' } },
        },
        sessionActive: false,
        modelSelectionInput: { providerConnectionId: 'pc_explicit', modelId: 'explicit-model' },
        nowMs: 42,
    }).selection?.ref).toEqual({
        agentTargetKey: 'agent:happier.agent.codex/codex',
        providerConnectionId: 'pc_explicit',
        modelId: 'explicit-model',
    });
  });
});
