import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createPlainSessionOwnerMetadataEnvelopeV1,
  SessionOwnerMetadataV1Schema,
  type SessionOwnerMetadataEnvelopeV1,
} from '@happier-dev/protocol';
import { RpcError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';

const {
  callSessionRpc,
  resolveSessionTransportContext,
  updateSessionMetadataWithRetry,
} = vi.hoisted(() => ({
  callSessionRpc: vi.fn(),
  resolveSessionTransportContext: vi.fn(),
  updateSessionMetadataWithRetry: vi.fn(),
}));

vi.mock('@/session/transport/rpc/sessionRpc', () => ({ callSessionRpc }));
vi.mock('./resolveSessionTransportContext', () => ({ resolveSessionTransportContext }));
vi.mock('@/session/metadata/updateSessionMetadataWithRetry', () => ({
  updateSessionMetadataWithRetry,
}));

import { setSessionModel } from './setSessionModel';

const credentials = {
  token: 'token',
  encryption: { type: 'legacy' as const, secret: new Uint8Array([1, 2, 3, 4]) },
};

const metadata = {
  flavor: 'codex',
  modelSelectionIntentV1: {
    v: 1,
    updatedAt: 10,
    selection: {
      agentTargetKey: 'agent:happier.agent.codex/codex',
      providerConnectionId: 'pc_work',
      modelId: 'old-model',
    },
  },
} as const;

function transport(
  active: boolean,
  rawMetadata: Readonly<{
    metadata: string;
    metadataLayoutVersion: number;
    ownerMetadata?: SessionOwnerMetadataEnvelopeV1;
    encryptionMode: 'plain' | 'e2ee';
  }> = {
    metadata: JSON.stringify(metadata),
    metadataLayoutVersion: 0,
    encryptionMode: 'plain',
  },
) {
  return {
    ok: true as const,
    sessionId: 'sess-1',
    accountEncryptionCurrentness: {
      mode: rawMetadata.encryptionMode,
      version: 1,
      signingKeyFingerprint: null,
      contentKeyFingerprint: null,
      updatedAt: 1,
    },
    rawSession: {
      id: 'sess-1',
      active,
      metadataVersion: 1,
      ...rawMetadata,
    },
    ...(rawMetadata.encryptionMode === 'plain'
      ? { mode: 'plain' as const, ctx: null }
      : {
          mode: 'e2ee' as const,
          ctx: {
            encryptionKey: new Uint8Array([1, 2, 3, 4]),
            encryptionVariant: 'legacy' as const,
          },
        }),
  };
}

describe('setSessionModel', () => {
  beforeEach(() => {
    vi.useRealTimers();
    callSessionRpc.mockReset();
    resolveSessionTransportContext.mockReset();
    updateSessionMetadataWithRetry.mockReset();
  });

  it('settles a reasserted published active model without a runner RPC or metadata write', async () => {
    const selection = { ...metadata.modelSelectionIntentV1.selection, providerConnectionId: null };
    const activeMetadata = { ...metadata, modelSelectionIntentV1: { ...metadata.modelSelectionIntentV1, selection }, sessionModelsV1: {
      v: 1, agentId: 'codex', updatedAt: 20, currentModelId: selection.modelId,
      availableModels: [], activeSelectionV1: { v: 1, selection, source: 'runtime_apply',
        runner: { pid: 42, processStartTimeMs: 1 } },
    } };
    resolveSessionTransportContext.mockResolvedValue(transport(true, {
      metadata: JSON.stringify(activeMetadata), metadataLayoutVersion: 0, encryptionMode: 'plain',
    }));
    callSessionRpc.mockRejectedValue(new Error('RPC call timeout'));
    await expect(setSessionModel({ credentials, idOrPrefix: 'sess-1', modelId: selection.modelId }))
      .resolves.toEqual({ ok: true, status: 'already_active', sessionId: 'sess-1', activeSelection: selection });
    expect(callSessionRpc).not.toHaveBeenCalled();
    expect(updateSessionMetadataWithRetry).not.toHaveBeenCalled();
  });

  it.each(['capture', 'armed', 'provider'] as const)('keeps %s mutations on the active runner path', async variant => {
    const selection = { ...metadata.modelSelectionIntentV1.selection, providerConnectionId: null };
    const activeMetadata = { ...metadata, modelSelectionIntentV1: { ...metadata.modelSelectionIntentV1,
      selection: variant === 'armed' ? { ...selection, modelId: 'armed-model' } : selection },
      sessionModelsV1: { v: 1, agentId: 'codex', updatedAt: 20, currentModelId: selection.modelId,
        availableModels: [], activeSelectionV1: { v: 1, selection, source: 'runtime_apply',
          runner: { pid: 42, processStartTimeMs: 1 } } } };
    resolveSessionTransportContext.mockResolvedValue(transport(true, {
      metadata: JSON.stringify(activeMetadata), metadataLayoutVersion: 0, encryptionMode: 'plain',
    }));
    callSessionRpc.mockRejectedValue(new Error('RPC call timeout'));
    await expect(setSessionModel({ credentials, idOrPrefix: 'sess-1', modelId: selection.modelId,
      ...(variant === 'capture' ? { captureBefore: true } : {}),
      ...(variant === 'provider' ? { providerConnectionId: 'pc_other' } : {}),
    })).resolves.toMatchObject({ ok: false, status: 'owner_unavailable' });
    expect(callSessionRpc).toHaveBeenCalledTimes(1);
  });

  it('asks a running Session on a Connected Account for the new model of that account, and leaves it only when told to', async () => {
    const ref = { source: 'connected_account' as const, agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'old-model',
      purpose: { consumer: { pluginId: 'acme.gateway', localId: 'gateway' }, purpose: 'upstream' }, endpointTemplateId: 'api' };
    resolveSessionTransportContext.mockResolvedValue(transport(true, {
      metadata: JSON.stringify({ flavor: 'codex', modelSelectionIntentV2: { v: 2, updatedAt: 10, ref } }),
      metadataLayoutVersion: 0, encryptionMode: 'plain',
    }));
    const native = { agentTargetKey: ref.agentTargetKey, providerConnectionId: null, modelId: 'next-model' };
    callSessionRpc.mockResolvedValue({ ok: false, status: 'restart_required', activeSelection: { ...native, modelId: 'old-model' },
      requestedSelection: native, reason: 'provider_binding_changed' });
    const change = { credentials, idOrPrefix: 'sess-1', modelId: 'next-model' };
    await expect(setSessionModel(change)).resolves.toMatchObject({ ok: false, status: 'restart_required' });
    await setSessionModel({ ...change, providerConnectionId: null });
    expect(callSessionRpc.mock.calls.map(([call]) => call.request.selection)).toEqual([{ ...ref, modelId: 'next-model' }, native]);
    // The one-step undo record cannot name an account, so the change is not made without it.
    await expect(setSessionModel({ ...change, captureBefore: true })).resolves.toEqual({ ok: false, code: 'unsupported' });
  });

  it.each([['choice', { modelId: 'next-model' }], ['return to the current model', { unarm: true }]] as const)(
    'tells a Team member whose %s the Session follows that only its owner can save it', async (_name, change) => {
    const target = transport(true);
    resolveSessionTransportContext.mockResolvedValue({ ...target, rawSession: { ...target.rawSession,
      share: { accessLevel: 'admin', canApprovePermissions: false, grantableAccessLevel: 'admin' } } });
    const ref = { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'next-model' };
    const answer = { ok: true, status: 'applied', activeSelection: ref, unsavedIntent: { ref, updatedAt: 7 } };
    callSessionRpc.mockResolvedValue(answer);
    updateSessionMetadataWithRetry.mockRejectedValue(new Error('Only the owner can write this record'));
    await expect(setSessionModel({ credentials, idOrPrefix: 'sess-1', ...change }))
      .resolves.toEqual({ ok: false, code: 'session_model_not_saved', sessionId: 'sess-1' });
    expect(updateSessionMetadataWithRetry).not.toHaveBeenCalled();
  });

  it('does not treat remembered intent alone as a confirmed active model', async () => {
    resolveSessionTransportContext.mockResolvedValue(transport(true));
    callSessionRpc.mockRejectedValue(new Error('RPC call timeout'));
    await expect(setSessionModel({ credentials, idOrPrefix: 'sess-1',
      modelId: metadata.modelSelectionIntentV1.selection.modelId, providerConnectionId: 'pc_work' }))
      .resolves.toMatchObject({ ok: false, status: 'owner_unavailable' });
    expect(callSessionRpc).toHaveBeenCalledTimes(1);
  });

  it('rejects a request without either model selection input', async () => {
    resolveSessionTransportContext.mockResolvedValue(transport(false));

    await expect(setSessionModel({
      credentials,
      idOrPrefix: 'sess-1',
    })).rejects.toMatchObject({
      code: 'model_selection_agent_target_unknown',
    });

    expect(callSessionRpc).not.toHaveBeenCalled();
    expect(updateSessionMetadataWithRetry).not.toHaveBeenCalled();
  });

  it('routes an active literal native-default selection to the exact private owner', async () => {
    resolveSessionTransportContext.mockResolvedValue(transport(true));
    callSessionRpc.mockResolvedValue({
      ok: false,
      status: 'restart_required',
      activeSelection: metadata.modelSelectionIntentV1.selection,
      requestedSelection: {
        agentTargetKey: 'agent:happier.agent.codex/codex',
        providerConnectionId: null,
        modelId: 'default',
      },
    });

    await expect(setSessionModel({
      credentials,
      idOrPrefix: 'sess-1',
      modelId: 'default',
      providerConnectionId: null,
    })).resolves.toMatchObject({
      ok: false,
      status: 'restart_required',
      requestedSelection: {
        providerConnectionId: null,
        modelId: 'default',
      },
    });

    expect(callSessionRpc).toHaveBeenCalledWith(expect.objectContaining({
      method: 'sess-1:session.model.transition',
      request: {
        v: 1,
        selection: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: null,
          modelId: 'default',
        },
      },
    }));
    expect(updateSessionMetadataWithRetry).not.toHaveBeenCalled();
  });
  it('forwards deferred timing and retains applied versus armed selections from the exact running owner', async () => {
    resolveSessionTransportContext.mockResolvedValue(transport(true));
    const requestedSelection = { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'next' };
    callSessionRpc.mockResolvedValue({ ok: true, status: 'armed', activeSelection: metadata.modelSelectionIntentV1.selection, requestedSelection });
    expect(await setSessionModel({ credentials, idOrPrefix: 'sess-1', modelId: 'next', providerConnectionId: null, applyTiming: 'next_prompt' }))
      .toMatchObject({ ok: true, status: 'armed', requestedSelection, activeSelection: metadata.modelSelectionIntentV1.selection });
    expect(callSessionRpc).toHaveBeenCalledWith(expect.objectContaining({ request: { v: 1, selection: requestedSelection, applyTiming: 'next_prompt' } }));
    expect(updateSessionMetadataWithRetry).not.toHaveBeenCalled();
  });

  it('returns owner_unavailable for an active transport failure without metadata fallback', async () => {
    resolveSessionTransportContext.mockResolvedValue(transport(true));
    callSessionRpc.mockRejectedValue(new Error('runner disconnected'));

    await expect(setSessionModel({
      credentials,
      idOrPrefix: 'sess-1',
      modelId: 'next-model',
    })).resolves.toMatchObject({
      ok: false,
      status: 'owner_unavailable',
      activeSelection: null,
      requestedSelection: {
        providerConnectionId: null,
        modelId: 'next-model',
      },
    });
    expect(updateSessionMetadataWithRetry).not.toHaveBeenCalled();
  });

  it('preserves the deciding predicate from a typed active RPC admission refusal', async () => {
    resolveSessionTransportContext.mockResolvedValue(transport(true));
    const cause = {
      phase: 'rpc.admission.execution',
      errorClass: 'Error',
      errorCode: RPC_ERROR_CODES.FORBIDDEN,
      httpStatus: 403,
      nativeErrorReason: 'verification_purpose',
    } as const;
    callSessionRpc.mockRejectedValue(new RpcError('Forbidden', RPC_ERROR_CODES.FORBIDDEN, cause));

    await expect(setSessionModel({ credentials, idOrPrefix: 'sess-1', modelId: 'next-model' }))
      .resolves.toMatchObject({
        ok: false,
        status: 'owner_unavailable',
        failureCause: { phase: 'turn_start', actionCause: cause },
      });
    expect(updateSessionMetadataWithRetry).not.toHaveBeenCalled();
  });

  it('projects unexpected active RPC failures before exposing model-transition details', async () => {
    resolveSessionTransportContext.mockResolvedValue(transport(true));
    callSessionRpc.mockRejectedValue(new Error([
      'client_secret=model-transition-client-secret-sentinel',
      'https://alice:credential-url-sentinel@example.test/model?access_token=query-token-sentinel',
      'path=/Users/alice/model-transition-private-sentinel.json',
    ].join(' ')));

    const result = await setSessionModel({
      credentials,
      idOrPrefix: 'sess-1',
      modelId: 'next-model',
    });

    expect(result).toMatchObject({
      ok: false,
      status: 'owner_unavailable',
      requestedSelection: { modelId: 'next-model' },
    });
    if (result.ok || !('reason' in result)) throw new Error('Expected owner-unavailable reason');
    expect(result.reason).not.toContain('model-transition-client-secret-sentinel');
    expect(result.reason).not.toContain('credential-url-sentinel');
    expect(result.reason).not.toContain('query-token-sentinel');
    expect(result.reason).not.toContain('/Users/alice/model-transition-private-sentinel.json');
    expect(updateSessionMetadataWithRetry).not.toHaveBeenCalled();
  });

  it('projects an active owner failure reason before exposing model-transition details', async () => {
    resolveSessionTransportContext.mockResolvedValue(transport(true));
    callSessionRpc.mockResolvedValue({
      ok: false,
      status: 'apply_failed',
      activeSelection: metadata.modelSelectionIntentV1.selection,
      requestedSelection: {
        agentTargetKey: 'agent:happier.agent.codex/codex',
        providerConnectionId: null,
        modelId: 'next-model',
      },
      reason: [
        'client_secret=model-result-client-secret-sentinel',
        'https://alice:model-result-password-sentinel@example.test/model?access_token=model-result-query-token-sentinel',
        'path=/Users/alice/model-result-private-sentinel.json',
      ].join(' '),
    });

    const result = await setSessionModel({
      credentials,
      idOrPrefix: 'sess-1',
      modelId: 'next-model',
    });

    expect(result).toMatchObject({
      ok: false,
      status: 'apply_failed',
      requestedSelection: { modelId: 'next-model' },
    });
    if (result.ok || !('reason' in result)) throw new Error('Expected active-owner reason');
    expect(result.reason).not.toContain('model-result-client-secret-sentinel');
    expect(result.reason).not.toContain('model-result-password-sentinel');
    expect(result.reason).not.toContain('model-result-query-token-sentinel');
    expect(result.reason).not.toContain('/Users/alice/model-result-private-sentinel.json');
    expect(updateSessionMetadataWithRetry).not.toHaveBeenCalled();
  });

  it('inherits an omitted provider id from active binding facts, not a pending restart proposal', async () => {
    resolveSessionTransportContext.mockResolvedValue(transport(true, {
      metadata: JSON.stringify({
      ...metadata,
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
        updatedAt: 11,
        selection: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: 'pc_pending',
          modelId: 'pending-restart-model',
        },
      },
      }),
      metadataLayoutVersion: 0,
      encryptionMode: 'plain',
    }));
    callSessionRpc.mockResolvedValue({
      ok: false,
      status: 'restart_required',
      activeSelection: {
        agentTargetKey: 'agent:happier.agent.codex/codex',
        providerConnectionId: 'pc_active',
        modelId: 'active-model',
      },
      requestedSelection: {
        agentTargetKey: 'agent:happier.agent.codex/codex',
        providerConnectionId: 'pc_active',
        modelId: 'next-model',
      },
    });

    await setSessionModel({
      credentials,
      idOrPrefix: 'sess-1',
      modelId: 'next-model',
    });

    expect(callSessionRpc).toHaveBeenCalledWith(expect.objectContaining({
      request: {
        v: 1,
        selection: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: 'pc_active',
          modelId: 'next-model',
        },
      },
    }));
  });

  it.each([
    { active: true, expectedProviderConnectionId: 'pc_active' },
    { active: false, expectedProviderConnectionId: 'pc_pending' },
  ])(
    'reads layout-v1 owner target and $active session model facts from the owner envelope',
    async ({ active, expectedProviderConnectionId }) => {
      const ownerMetadata = SessionOwnerMetadataV1Schema.parse({
        v: 1,
        workspace: {
          flavor: 'codex',
        },
        runtime: {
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
            updatedAt: 11,
            selection: {
              agentTargetKey: 'agent:happier.agent.codex/codex',
              providerConnectionId: 'pc_pending',
              modelId: 'pending-restart-model',
            },
          },
        },
      });
      resolveSessionTransportContext.mockResolvedValue(transport(active, {
        metadata: JSON.stringify({
          v: 1,
          agentPresentation: { agentId: 'codex' },
        }),
        metadataLayoutVersion: 1,
        ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(ownerMetadata),
        encryptionMode: 'plain',
      }));
      callSessionRpc.mockResolvedValue({
        ok: false,
        status: 'restart_required',
        activeSelection: null,
        requestedSelection: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: expectedProviderConnectionId,
          modelId: 'next-model',
        },
      });
      updateSessionMetadataWithRetry.mockImplementation(async (input) => ({
        metadata: input.updater({
          flavor: 'codex',
          modelSelectionIntentV1: ownerMetadata.runtime?.modelSelectionIntentV1,
        }),
        version: 2,
      }));

      const result = await setSessionModel({
        credentials,
        idOrPrefix: 'sess-1',
        modelId: 'next-model',
      });

      expect(result).toMatchObject({
        [active ? 'requestedSelection' : 'selection']: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: expectedProviderConnectionId,
          modelId: 'next-model',
        },
      });
    },
  );

  it('fails closed when layout-v1 owner metadata is unreadable', async () => {
    resolveSessionTransportContext.mockResolvedValue(transport(true, {
      metadata: JSON.stringify({
        v: 1,
        agentPresentation: { agentId: 'codex' },
      }),
      metadataLayoutVersion: 1,
      ownerMetadata: {
        t: 'encrypted',
        c: 'not-an-owner-envelope',
      },
      encryptionMode: 'plain',
    }));

    await expect(setSessionModel({
      credentials,
      idOrPrefix: 'sess-1',
      modelId: 'next-model',
    })).resolves.toEqual({ ok: false, code: 'unsupported' });
    expect(callSessionRpc).not.toHaveBeenCalled();
    expect(updateSessionMetadataWithRetry).not.toHaveBeenCalled();
  });

  it('preserves a session lookup timeout before resolving a model selection', async () => {
    resolveSessionTransportContext.mockResolvedValue({
      ok: false,
      code: 'session_lookup_timeout',
    });

    await expect(setSessionModel({
      credentials,
      idOrPrefix: 'c123456789012345678901234',
      modelId: 'next-model',
    })).resolves.toEqual({ ok: false, code: 'session_lookup_timeout' });

    expect(callSessionRpc).not.toHaveBeenCalled();
    expect(updateSessionMetadataWithRetry).not.toHaveBeenCalled();
  });

  it('accepts a restart-required source proposal while inactive using owner-assigned order', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(100);
    resolveSessionTransportContext.mockResolvedValue(transport(false));
    updateSessionMetadataWithRetry.mockImplementation(async (input) => {
      const next = input.updater(metadata);
      return { metadata: next, version: 2 };
    });

    await expect(setSessionModel({
      credentials,
      idOrPrefix: 'sess-1',
      modelId: 'default',
      providerConnectionId: null,
      updatedAt: 9_999_999,
    })).resolves.toMatchObject({
      ok: true,
      status: 'intent_updated',
      updatedAt: 100,
      selection: {
        providerConnectionId: null,
        modelId: 'default',
      },
    });
    expect(callSessionRpc).not.toHaveBeenCalled();
  });

  describe('a stopped Session of an Agent that keeps its conversation with the Provider', () => {
    const agentTargetKey = 'agent:happier.agent.fx/fx';
    const providerBindingV1 = { v: 1, connectionId: 'pc_work', contributionKey: null, connectionRevision: 1, protocol: 'openai-chat',
      materialization: 'spawnEnv', compatibilityFingerprint: 'compatibility:v1:a', bindingSecurityFingerprint: 'binding-security:v1:a',
      displaySnapshot: { providerName: 'Provider', connectionName: 'Work', connectionRole: 'named', connectionDisplayNameMode: 'custom' } };
    const stopped = (seq: number, ran: Record<string, unknown> = { providerBindingV1 }) => {
      const saved = { flavor: 'fx', modelSelectionIntentV1: { v: 1, updatedAt: 10,
        selection: { agentTargetKey, providerConnectionId: 'pc_work', modelId: 'old-model' } }, ...ran };
      const target = transport(false, { metadata: JSON.stringify(saved), metadataLayoutVersion: 0, encryptionMode: 'plain' });
      resolveSessionTransportContext.mockResolvedValue({ ...target, rawSession: { ...target.rawSession, seq } });
      updateSessionMetadataWithRetry.mockImplementation(async (input) => ({ metadata: input.updater(saved), version: 2 }));
    };
    const choose = (modelId: string, providerConnectionId: string | null) =>
      setSessionModel({ credentials, idOrPrefix: 'sess-1', modelId, providerConnectionId });

    it('refuses the own sign-in when it is chosen and saves nothing', async () => {
      stopped(3);
      await expect(choose('default', null)).resolves.toMatchObject({ ok: false, status: 'unsupported',
        activeSelection: { providerConnectionId: 'pc_work', modelId: 'old-model' },
        failureCause: { code: 'agent_conversation_stays_with_provider' } });
      expect(updateSessionMetadataWithRetry).not.toHaveBeenCalled();
    });

    it('saves another Provider, a choice without messages, and one that never ran on a Provider', async () => {
      stopped(3);
      await expect(choose('other', 'pc_other')).resolves.toMatchObject({ ok: true, status: 'intent_updated' });
      stopped(0);
      await expect(choose('default', null)).resolves.toMatchObject({ ok: true, status: 'intent_updated' });
      stopped(3, {});
      await expect(choose('default', null)).resolves.toMatchObject({ ok: true, status: 'intent_updated' });
    });
  });

  it('commits an exact Team resource V2 model intent and revision witness in one inactive CAS', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(100);
    resolveSessionTransportContext.mockResolvedValue(transport(false));
    updateSessionMetadataWithRetry.mockImplementation(async (input) => ({
      metadata: input.updater(metadata),
      version: 2,
    }));

    await expect(setSessionModel({
      credentials,
      idOrPrefix: 'sess-1',
      teamCredentialModel: {
        kind: 'team_credential_provider_model',
        teamId: 'team-1',
        resourceId: 'resource-1',
        expectedResourceRevision: 7,
        deliveryMode: 'brokered',
        agentTargetKey: 'agent:happier.agent.codex/codex',
        modelId: 'team-model',
      },
    })).resolves.toMatchObject({
      ok: true,
      status: 'intent_updated',
      selection: {
        v: 2,
        updatedAt: 100,
        ref: {
          source: 'team_resource', resourceId: 'resource-1', teamId: 'team-1',
          expectedResourceRevision: 7, deliveryMode: 'brokered',
          agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'team-model',
        },
      },
    });

    expect(updateSessionMetadataWithRetry).toHaveBeenCalledWith(expect.objectContaining({
      sessionExpectation: { kind: 'inactive_model_intent' },
      teamCredentialBindings: [{
        v: 1,
        slot: { kind: 'provider_model' },
        resourceId: 'resource-1',
        expectedResourceRevision: 7,
        deliveryMode: 'brokered',
        teamId: 'team-1',
        providerModelSelection: { agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'team-model' },
      }],
    }));
    const update = updateSessionMetadataWithRetry.mock.calls[0]?.[0]?.updater;
    expect(update(metadata)).toMatchObject({
      modelSelectionIntentV2: {
        v: 2,
        updatedAt: 100,
        ref: {
          source: 'team_resource', resourceId: 'resource-1', teamId: 'team-1',
          expectedResourceRevision: 7, deliveryMode: 'brokered',
          agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'team-model',
        },
      },
    });
    expect(update(metadata)).not.toHaveProperty('modelSelectionIntentV1');
    expect(callSessionRpc).not.toHaveBeenCalled();
  });

  it('names the exact model when a running Session changes to a directly shared Team model', async () => {
    resolveSessionTransportContext.mockResolvedValue(transport(true));
    updateSessionMetadataWithRetry.mockImplementation(async (input) => ({ metadata: input.updater(metadata), version: 2 }));

    await expect(setSessionModel({
      credentials,
      idOrPrefix: 'sess-1',
      teamCredentialModel: {
        kind: 'team_credential_provider_model', teamId: 'team-1', resourceId: 'resource-1',
        expectedResourceRevision: 7, deliveryMode: 'direct',
        agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'team-model-b',
      },
    })).resolves.toMatchObject({ ok: true, status: 'intent_updated' });
    expect(updateSessionMetadataWithRetry).toHaveBeenCalledWith(expect.objectContaining({
      teamCredentialBindings: [{
        v: 1, slot: { kind: 'provider_model' }, resourceId: 'resource-1', expectedResourceRevision: 7,
        deliveryMode: 'direct', teamId: 'team-1',
        providerModelSelection: { agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'team-model-b' },
      }],
    }));
  });

  it('commits an active Team selection and truthfully requires the existing restart lifecycle', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(100);
    resolveSessionTransportContext.mockResolvedValue(transport(true));
    updateSessionMetadataWithRetry.mockImplementation(async (input) => ({ metadata: input.updater(metadata), version: 2 }));

    await expect(setSessionModel({
      credentials,
      idOrPrefix: 'sess-1',
      teamCredentialModel: {
        kind: 'team_credential_provider_model', teamId: 'team-1', resourceId: 'resource-1',
        expectedResourceRevision: 7, deliveryMode: 'brokered',
        agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'team-model',
      },
      teamVisibilityGrantConsent: { teamId: 'team-1' },
    })).resolves.toMatchObject({
      ok: false,
      status: 'restart_required',
      requestedTeamSelection: expect.objectContaining({
        teamId: 'team-1', resourceId: 'resource-1', deliveryMode: 'brokered',
      }),
    });
    expect(updateSessionMetadataWithRetry).toHaveBeenCalledWith(expect.objectContaining({
      sessionExpectation: undefined,
      teamVisibilityGrantConsent: { teamId: 'team-1' },
    }));
  });

  it('refuses a Team resource transition when activation wins the inactive CAS', async () => {
    resolveSessionTransportContext
      .mockResolvedValueOnce(transport(false))
      .mockResolvedValueOnce(transport(true));
    updateSessionMetadataWithRetry.mockRejectedValue(Object.assign(new Error('active'), {
      code: 'session_active' as const,
      retryable: false as const,
    }));

    await expect(setSessionModel({
      credentials,
      idOrPrefix: 'sess-1',
      teamCredentialModel: {
        kind: 'team_credential_provider_model',
        teamId: 'team-1',
        resourceId: 'resource-1',
        expectedResourceRevision: 7,
        deliveryMode: 'brokered',
        agentTargetKey: 'agent:happier.agent.codex/codex',
        modelId: 'team-model',
      },
    })).resolves.toMatchObject({
      ok: false,
      status: 'team_resource_active_transition_unsupported',
      reason: 'session_activated_before_team_resource_commit',
    });
    expect(callSessionRpc).not.toHaveBeenCalled();
  });

  it('reroutes an inactive snapshot through the exact live owner when the conditioned metadata CAS observes activation', async () => {
    resolveSessionTransportContext
      .mockResolvedValueOnce(transport(false))
      .mockResolvedValueOnce(transport(true, {
        metadata: JSON.stringify({
          ...metadata,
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
              providerName: 'Provider',
              connectionName: 'Active',
              connectionRole: 'named',
              connectionDisplayNameMode: 'custom',
            },
          },
        }),
        metadataLayoutVersion: 0,
        encryptionMode: 'plain',
      }));
    updateSessionMetadataWithRetry.mockRejectedValue(
      Object.assign(new Error('Session became active'), {
        code: 'session_active' as const,
        retryable: false as const,
      }),
    );
    const liveResult = {
      ok: true as const,
      status: 'applied' as const,
      activeSelection: {
        agentTargetKey: 'agent:happier.agent.codex/codex',
        providerConnectionId: 'pc_active',
        modelId: 'next-model',
      },
    };
    callSessionRpc.mockResolvedValue(liveResult);

    await expect(setSessionModel({
      credentials,
      idOrPrefix: 'sess-1',
      modelId: 'next-model',
    })).resolves.toEqual({
      ...liveResult,
      sessionId: 'sess-1',
    });

    expect(resolveSessionTransportContext).toHaveBeenCalledTimes(2);
    expect(updateSessionMetadataWithRetry).toHaveBeenCalledTimes(1);
    expect(updateSessionMetadataWithRetry).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionExpectation: { kind: 'inactive_model_intent' },
      }),
    );
    expect(callSessionRpc).toHaveBeenCalledTimes(1);
    expect(callSessionRpc).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'sess-1',
      method: 'sess-1:session.model.transition',
      request: {
        v: 1,
        selection: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: 'pc_active',
          modelId: 'next-model',
        },
      },
    }));
  });

  it('does not retry metadata or invoke an unproven owner after an active conflict', async () => {
    resolveSessionTransportContext
      .mockResolvedValueOnce(transport(false))
      .mockResolvedValueOnce(transport(false));
    updateSessionMetadataWithRetry.mockRejectedValue(
      Object.assign(new Error('Session became active'), {
        code: 'session_active' as const,
        retryable: false as const,
      }),
    );

    await expect(setSessionModel({
      credentials,
      idOrPrefix: 'sess-1',
      modelId: 'next-model',
      providerConnectionId: null,
    })).resolves.toMatchObject({
      ok: false,
      status: 'owner_unavailable',
      sessionId: 'sess-1',
      reason: 'session_model_transition_owner_unproven',
    });

    expect(updateSessionMetadataWithRetry).toHaveBeenCalledTimes(1);
    expect(callSessionRpc).not.toHaveBeenCalled();
  });

  it('routes to the proven active owner after an inactive write conflicts with activation', async () => {
    resolveSessionTransportContext
      .mockResolvedValueOnce(transport(false))
      .mockResolvedValueOnce(transport(true));
    updateSessionMetadataWithRetry.mockRejectedValue(
      Object.assign(new Error('Session became active'), {
        code: 'session_active' as const,
        retryable: false as const,
      }),
    );
    const requestedSelection = { ...metadata.modelSelectionIntentV1.selection, modelId: 'next-model', providerConnectionId: null };
    callSessionRpc.mockResolvedValue({ ok: true, status: 'armed', activeSelection: metadata.modelSelectionIntentV1.selection, requestedSelection });

    await expect(setSessionModel({
      credentials,
      idOrPrefix: 'sess-1',
      modelId: 'next-model',
      providerConnectionId: null,
    })).resolves.toMatchObject({ ok: true, status: 'armed' });

    expect(updateSessionMetadataWithRetry).toHaveBeenCalledTimes(1);
    expect(callSessionRpc).toHaveBeenCalledWith(expect.objectContaining({
      method: 'sess-1:session.model.transition',
    }));
  });

  it('does not promote a stale CAS retry over a newer accepted intent', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(100);
    resolveSessionTransportContext.mockResolvedValue(transport(false));
    updateSessionMetadataWithRetry.mockImplementation(async (input) => {
      input.updater(metadata);
      const newer = {
        ...metadata,
        modelSelectionIntentV1: {
          ...metadata.modelSelectionIntentV1,
          updatedAt: 101,
          selection: {
            ...metadata.modelSelectionIntentV1.selection,
            modelId: 'newer-model',
          },
        },
      };
      return { metadata: input.updater(newer), version: 3 };
    });

    await expect(setSessionModel({
      credentials,
      idOrPrefix: 'sess-1',
      modelId: 'stale-model',
    })).resolves.toMatchObject({
      ok: false,
      status: 'superseded',
      requestedSelection: { modelId: 'stale-model' },
    });
  });

  it('refuses an omitted-connection model set when the ACTIVE binding is unreadable', async () => {
    // A present-but-unparsable applied binding cannot prove the runner is
    // native. Publishing a native transition here would ask the live owner to
    // re-point the Session at the Agent's own catalog.
    resolveSessionTransportContext.mockResolvedValue(transport(true, {
      metadata: JSON.stringify({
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
      }),
      metadataLayoutVersion: 0,
      encryptionMode: 'plain',
    }));

    await expect(setSessionModel({
      credentials,
      idOrPrefix: 'sess-1',
      modelId: 'next-model',
    })).rejects.toMatchObject({
      code: 'model_selection_session_provider_state_unreadable',
    });

    expect(callSessionRpc).not.toHaveBeenCalled();
    expect(updateSessionMetadataWithRetry).not.toHaveBeenCalled();
  });

  it('refuses an omitted-connection model set when the INACTIVE persisted intent is unreadable', async () => {
    resolveSessionTransportContext.mockResolvedValue(transport(false, {
      metadata: JSON.stringify({
        flavor: 'codex',
        modelSelectionIntentV1: { selection: { providerConnectionId: 'pc_work' } },
      }),
      metadataLayoutVersion: 0,
      encryptionMode: 'plain',
    }));

    await expect(setSessionModel({
      credentials,
      idOrPrefix: 'sess-1',
      modelId: 'next-model',
    })).rejects.toMatchObject({
      code: 'model_selection_session_provider_state_unreadable',
    });

    expect(updateSessionMetadataWithRetry).not.toHaveBeenCalled();
    expect(callSessionRpc).not.toHaveBeenCalled();
  });

  it('still applies an explicitly named connection over unreadable ambient state', async () => {
    resolveSessionTransportContext.mockResolvedValue(transport(false, {
      metadata: JSON.stringify({
        flavor: 'codex',
        modelSelectionIntentV1: { selection: { providerConnectionId: 'pc_work' } },
      }),
      metadataLayoutVersion: 0,
      encryptionMode: 'plain',
    }));
    updateSessionMetadataWithRetry.mockImplementation(async (input) => ({
      metadata: input.updater({ flavor: 'codex' }),
      version: 2,
    }));

    await expect(setSessionModel({
      credentials,
      idOrPrefix: 'sess-1',
      modelId: 'next-model',
      providerConnectionId: 'pc_explicit',
    })).resolves.toMatchObject({
      ok: true,
      status: 'intent_updated',
      selection: {
        agentTargetKey: 'agent:happier.agent.codex/codex',
        providerConnectionId: 'pc_explicit',
        modelId: 'next-model',
      },
    });
  });
});
