import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProviderBoundModelRefSchema } from '@happier-dev/protocol/providers/model-selection';
import { createPlainSessionOwnerMetadataEnvelopeV1, createSessionOwnerMetadataV1 } from '@happier-dev/protocol';
import { ConnectedAccountSessionModelRefV2Schema } from '@happier-dev/protocol/providers/selection/v2';
import { SessionModelTransitionResultV1Schema } from '@happier-dev/protocol/sessions/control/modelTransitionV1';
import { listCompiledActionCliCommandsForRoot } from '@/cli/actions/compiledCommands';
import { SESSION_SET_MODEL_PRESENTATION } from '@/cli/commands/session/sessionLeafPresentation';
import { normalizeActionExecuteResult } from '@/cli/commands/session/shared/normalizeActionExecuteResult';

import { createCliSessionModelActionDeps } from './cliModelActionDeps';
// Collect the real lazy service before cases; shared-host module loading is not a turn deadline.
import './setSessionModel';

const { fetchSessionById, fetchAccountEncryptionCurrentness, callSessionRpc, patchSessionMetadataEnvelopeTuple } = vi.hoisted(() => ({
  fetchSessionById: vi.fn(),
  fetchAccountEncryptionCurrentness: vi.fn(),
  callSessionRpc: vi.fn(),
  patchSessionMetadataEnvelopeTuple: vi.fn(),
}));

// Home HTTP and Session RPC are network boundaries; selection and result owners stay real.
vi.mock('@/session/transport/http/sessionsHttp', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/session/transport/http/sessionsHttp')>(),
  fetchSessionById,
  patchSessionMetadataEnvelopeTuple,
}));
vi.mock('@/api/client/credentialAxios', async importOriginal => {
  const { answerAccountEncryptionCurrentness } = await import('@/testkit/http/accountEncryptionCurrentnessHome');
  return answerAccountEncryptionCurrentness(await importOriginal<typeof import('@/api/client/credentialAxios')>(), fetchAccountEncryptionCurrentness);
});
vi.mock('@/session/transport/rpc/sessionRpc', () => ({ callSessionRpc }));

describe('CLI model transition recovery', () => {
  const sessionId = 'cmvy5lpvq002gmcuzfxyyduax';
  const activeSelection = ProviderBoundModelRefSchema.parse({
    agentTargetKey: 'agent:happier.agent.codex/codex',
    providerConnectionId: 'pc_work',
    modelId: 'gpt-6-luna',
  });
  const requestedSelection = { ...activeSelection, modelId: 'shared-model' };

  beforeEach(() => {
    vi.clearAllMocks();
    fetchAccountEncryptionCurrentness.mockResolvedValue({
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
    });
    fetchSessionById.mockResolvedValue({
      id: sessionId, active: true, activeAt: 1, metadataVersion: 1,
      encryptionMode: 'plain', metadataLayoutVersion: 0,
      // Retained layout-0 record, matching setSessionModel's existing transport fixture.
      metadata: JSON.stringify({
        flavor: 'codex',
        modelSelectionIntentV1: { v: 1, updatedAt: 1, selection: activeSelection },
      }),
    });
  });

  it('retains the unavailable model owner phase through an RPC failure', async () => {
    callSessionRpc.mockRejectedValue(new Error('RPC target unavailable'));
    const deps = createCliSessionModelActionDeps({
      token: 'fixture-token', credentials: { token: 'fixture-token', encryption: null }, sessionId: '', mode: 'plain', ctx: null,
    }, { projectHomeId: 'fixture-home', resolveServerRequestHeaders: () => null });

    const result = await deps.sessionModelSet!({ sessionId, modelId: requestedSelection.modelId,
      providerConnectionId: requestedSelection.providerConnectionId });

    expect(result).toMatchObject({ ok: false, errorCode: 'owner_unavailable',
      details: { status: 'owner_unavailable', activeSelection: null, requestedSelection,
        failureCause: { phase: 'turn_start', failureReason: 'unknown' } } });
  });

  it('says what to do when the Home refuses another shared model on a borrowed computer', async () => {
    const converted = createSessionOwnerMetadataV1({ metadata: { flavor: 'codex' } });
    if (!converted.ok) throw new Error('Invalid owner fixture');
    fetchSessionById.mockResolvedValue({
      id: sessionId, active: false, activeAt: 1, metadataLayoutVersion: 1, encryptionMode: 'plain',
      metadata: JSON.stringify({ v: 1 }), metadataVersion: 1,
      ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(converted.ownerMetadata), ownerMetadataVersion: 1,
      agentState: null, agentStateVersion: 0,
    });
    patchSessionMetadataEnvelopeTuple.mockResolvedValue({ success: false,
      error: 'session_team_credential_binding_rejected', reason: 'authentication_unavailable' });
    const deps = createCliSessionModelActionDeps({
      token: 'fixture-token', credentials: { token: 'fixture-token', encryption: null }, sessionId: '', mode: 'plain', ctx: null,
    }, { projectHomeId: 'fixture-home', resolveServerRequestHeaders: () => null });

    const result = await deps.sessionModelSet!({ sessionId, modelId: 'shared-model', teamCredentialModel: {
      kind: 'team_credential_provider_model', resourceId: 'model-b', teamId: 'team-1', expectedResourceRevision: 0,
      deliveryMode: 'direct', agentTargetKey: activeSelection.agentTargetKey, modelId: 'shared-model' } });

    expect(result).toEqual({ ok: false, errorCode: 'session_team_credential_binding_rejected',
      error: 'This Team’s sign-in policy couldn’t be checked. Try again in a moment.',
      details: { reason: 'authentication_unavailable' } });
  });

  it.each([
    ['the Home refuses it', 'session_team_credential_binding_rejected', 'You no longer have access to this shared model. Choose another model.',
      { success: false, error: 'session_team_credential_binding_rejected', reason: 'disabled' }],
    ['the Home cannot be reached', 'publication_failed_rolled_back',
      'The model change couldn’t be saved, so the previous model is still in use. Choose the model again.', new Error('connect ECONNREFUSED')],
  ] as const)('says what to do when a cancelled switch cannot go back to the shared model because %s', async (_name, errorCode, error, answer) => {
    const converted = createSessionOwnerMetadataV1({ metadata: { flavor: 'codex' } });
    if (!converted.ok) throw new Error('Invalid owner fixture');
    fetchSessionById.mockResolvedValue({
      id: sessionId, active: true, activeAt: 1, share: null, metadataLayoutVersion: 1, encryptionMode: 'plain',
      metadata: JSON.stringify({ v: 1 }), metadataVersion: 1,
      ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(converted.ownerMetadata), ownerMetadataVersion: 1,
      agentState: null, agentStateVersion: 0,
    });
    callSessionRpc.mockResolvedValue({ ok: true, status: 'applied', activeSelection: { ...requestedSelection, providerConnectionId: null },
      unsavedIntent: { updatedAt: 9, ref: { source: 'team_resource', resourceId: 'model-b', teamId: 'team-1', expectedResourceRevision: 0,
        deliveryMode: 'brokered', agentTargetKey: activeSelection.agentTargetKey, modelId: 'shared-model' } } });
    if (answer instanceof Error) patchSessionMetadataEnvelopeTuple.mockRejectedValue(answer);
    else patchSessionMetadataEnvelopeTuple.mockResolvedValue(answer);
    const deps = createCliSessionModelActionDeps({
      token: 'fixture-token', credentials: { token: 'fixture-token', encryption: null }, sessionId: '', mode: 'plain', ctx: null,
    }, { projectHomeId: 'fixture-home', resolveServerRequestHeaders: () => null });
    const result = await deps.sessionModelUnarm!({ sessionId, context: {} });
    expect(result).toMatchObject({ ok: false, errorCode, error });
    if ('reason' in answer) expect(result).toHaveProperty('details.reason', answer.reason);
  });

  it('forwards a Connected Account selection to the active runner without applying the ambient connection', async () => {
    const modelSelection = ConnectedAccountSessionModelRefV2Schema.parse({
      source: 'connected_account', purpose: { consumer: { pluginId: 'provider.test', localId: 'gateway' }, purpose: 'inference' },
      endpointTemplateId: 'responses', agentTargetKey: activeSelection.agentTargetKey, modelId: activeSelection.modelId,
    });
    callSessionRpc.mockResolvedValue({ ok: false, status: 'restart_required', activeSelection,
      requestedSelection: { ...activeSelection, providerConnectionId: null }, reason: 'provider_binding_changed' });
    const deps = createCliSessionModelActionDeps({
      token: 'fixture-token', credentials: { token: 'fixture-token', encryption: null }, sessionId: '', mode: 'plain', ctx: null,
    }, { projectHomeId: 'fixture-home', resolveServerRequestHeaders: () => null });
    await expect(deps.sessionModelSet!({ sessionId, modelSelection })).resolves.toMatchObject({ ok: false, errorCode: 'restart_required' });
    expect(callSessionRpc).toHaveBeenCalledWith(expect.objectContaining({ request: { v: 1, selection: modelSelection } }));
  });

  it('reports the active and pending models when the runner arms a change for the next message', async () => {
    callSessionRpc.mockResolvedValue(SessionModelTransitionResultV1Schema.parse({
      ok: true, status: 'armed', activeSelection, requestedSelection,
    }));
    const deps = createCliSessionModelActionDeps({
      token: 'fixture-token', credentials: { token: 'fixture-token', encryption: null }, sessionId: '', mode: 'plain', ctx: null,
    }, { projectHomeId: 'fixture-home', resolveServerRequestHeaders: () => null });

    const result = await deps.sessionModelSet!({ sessionId, modelId: requestedSelection.modelId,
      providerConnectionId: requestedSelection.providerConnectionId });

    expect(result).toMatchObject({ ok: true, status: 'armed', modelId: activeSelection.modelId,
      activeSelection, requestedSelection });
    expect(normalizeActionExecuteResult({ ok: true, result }).ok).toBe(true);
    const command = listCompiledActionCliCommandsForRoot(['session', 'set-model']).find((entry) => entry.actionId === 'session.model.set');
    if (!command) throw new Error('Missing session model command');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await SESSION_SET_MODEL_PRESENTATION.presentSuccess!(result, {
        command, json: false, input: { sessionId }, callerInput: {},
      });
      const output = log.mock.calls.flat().join(' ');
      expect(output).toContain(requestedSelection.modelId);
      expect(output).toContain(activeSelection.modelId);
      expect(output).toContain('next message');
    } finally {
      log.mockRestore();
    }
  });

  it.each([
    ['restart_required', 'provider_binding_changed'],
    ['unsupported', 'exact_model_mutation_requires_live_transition'], ['apply_failed', undefined],
  ] as const)(
    'preserves %s (%s) and the actual model, and offers a new Session only when the next message can not apply the change',
    async (status, reason) => {
      const transition = SessionModelTransitionResultV1Schema.parse({
        ok: false, status, activeSelection, requestedSelection,
        ...(reason ? { reason } : {}),
        ...(status === 'apply_failed' ? { failureCause: {
          phase: 'turn_start', failureReason: 'unclassified_provider_error', providerErrorCode: -32602,
        } } : {}),
      });
      callSessionRpc.mockResolvedValue(transition);
      const deps = createCliSessionModelActionDeps({
        token: 'fixture-token',
        credentials: { token: 'fixture-token', encryption: null },
        sessionId: '', mode: 'plain', ctx: null,
      }, { projectHomeId: 'fixture-home', resolveServerRequestHeaders: () => null });

      const result = await deps.sessionModelSet!({ sessionId, modelId: requestedSelection.modelId,
        providerConnectionId: requestedSelection.providerConnectionId });

      expect(result).toMatchObject({ ok: false, errorCode: status,
        details: { status, activeSelection, requestedSelection,
          ...(status === 'apply_failed' && 'failureCause' in transition ? { failureCause: transition.failureCause } : {}),
        } });
      const presented = normalizeActionExecuteResult({ ok: true, result });
      expect(presented.ok).toBe(false);
      if (!presented.ok) {
        if (status === 'restart_required') expect(presented.errorMessage).toContain('happier session create');
        else expect(presented.errorMessage).toBe(status);
      }
    },
  );
});
