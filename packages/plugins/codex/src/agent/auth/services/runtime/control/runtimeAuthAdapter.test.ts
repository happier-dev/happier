import { describe, expect, it, vi } from 'vitest';

import { buildConnectedServiceCredentialRecord } from '@happier-dev/protocol';

import {
  createCodexConnectedAccountNativeAuthCodec,
  createCodexConnectedServiceRuntimeAuthAdapter,
} from './runtimeAuthAdapter.js';

function buildCodexCredential() {
  return buildConnectedServiceCredentialRecord({
    now: 1000,
    serviceId: 'openai-codex',
    profileId: 'work',
    kind: 'oauth',
    expiresAt: 2000,
    oauth: {
      accessToken: 'access',
      refreshToken: 'refresh',
      idToken: 'id',
      scope: null,
      tokenType: null,
      providerAccountId: 'acct-work',
      providerEmail: 'work@example.test',
    },
  });
}

describe('Codex runtime auth adapter', () => {
  it('declares that materialized Codex auth can be applied during an active turn', async () => {
    await expect(createCodexConnectedServiceRuntimeAuthAdapter().materializeActiveProfile({
      target: { agentId: 'codex' },
      selection: { serviceId: 'happier.agent.codex/openai-codex' },
    })).resolves.toEqual({
      supported: true,
      supportsInTurnApply: false,
    });
  });

  it('attributes runtime failures to the canonical qualified Connected Account service', () => {
    expect(createCodexConnectedServiceRuntimeAuthAdapter().classifyRuntimeAuthFailure({
      target: { agentId: 'codex' },
      selection: {
        serviceId: 'happier.agent.codex/openai-codex',
        profileId: 'work',
      },
      error: { code: 'refresh_token_expired' },
    })).toMatchObject({
      kind: 'auth_expired',
      serviceId: 'happier.agent.codex/openai-codex',
      profileId: 'work',
    });
  });

  it('applies the selected generation through the canonical session runtime callback', async () => {
    const record = buildCodexCredential();
    const applyConnectedServiceAuthGeneration = vi.fn(async () => ({
      ok: true,
      appliedVia: 'direct_live_hot_auth',
      verification: {
        activeAccountId: 'acct-work',
        proofStrength: 'exact',
        source: 'applied_credential',
      },
    }));
    const adapter = createCodexConnectedServiceRuntimeAuthAdapter();
    const materializeNativeAuth = vi.fn(async () => ({
      status: 'verified' as const,
      providerAccountId: 'acct-work',
    }));
    const selection = {
      applyReason: 'usage_limit',
      groupId: 'team',
      activeProfileId: 'work',
      fallbackProfileId: 'backup',
      generation: 4,
    };

    expect(adapter.canHotApply({
      target: { agentId: 'codex' },
      selection,
      applySelectedAuthGeneration: applyConnectedServiceAuthGeneration,
      materializeNativeAuth,
    })).toEqual({ supported: true });

    await expect(adapter.hotApply({
      target: { agentId: 'codex' },
      selection,
      applySelectedAuthGeneration: applyConnectedServiceAuthGeneration,
      materializeNativeAuth,
    })).resolves.toMatchObject({
      applied: true,
      reason: 'direct_live_hot_auth',
      verification: { activeAccountId: 'acct-work', proofStrength: 'exact' },
    });

    expect(applyConnectedServiceAuthGeneration).toHaveBeenCalledWith();
    expect(materializeNativeAuth).toHaveBeenCalledWith();
  });

  it('restarts onto an OpenAI API key without invoking OAuth hot apply', async () => {
    const applySelectedAuthGeneration = vi.fn(async () => ({ ok: true }));
    const materializeNativeAuth = vi.fn(async () => ({ status: 'verified' as const }));
    const input = {
      target: { agentId: 'codex' },
      selection: { serviceId: 'happier.voice.openai/openai' as const },
      applySelectedAuthGeneration,
      materializeNativeAuth,
    };
    const adapter = createCodexConnectedServiceRuntimeAuthAdapter();

    expect(adapter.canHotApply(input)).toMatchObject({ supported: false, recovery: 'restart_resume' });
    await expect(adapter.hotApply(input)).resolves.toMatchObject({ applied: false, recovery: 'restart_resume' });
    expect(applySelectedAuthGeneration).not.toHaveBeenCalled();
    expect(materializeNativeAuth).not.toHaveBeenCalled();
  });

  it('declines when the canonical session runtime callback is unavailable', async () => {
    const adapter = createCodexConnectedServiceRuntimeAuthAdapter();
    const selection = {};

    expect(adapter.canHotApply({
      target: { agentId: 'codex' },
      selection,
    })).toEqual({
      supported: false,
      reason: 'runtime_apply_callback_unavailable',
    });

    await expect(adapter.hotApply({
      target: { agentId: 'codex' },
      selection,
    })).resolves.toEqual({
      applied: false,
      reason: 'runtime_apply_callback_unavailable',
    });
  });

  it('does not let a direct-live callback smuggle restart recovery into Codex fan-out', async () => {
    const applyConnectedServiceAuthGeneration = vi.fn(async () => ({
      ok: false,
      errorCode: 'refresh_bridge_selection_update_failed',
      error: { phase: 'refresh-selection' },
      appliedVia: 'direct_live_hot_auth',
      activeAccountId: 'acct-work',
      recovery: 'restart_resume',
    }));
    const adapter = createCodexConnectedServiceRuntimeAuthAdapter();

    await expect(adapter.hotApply({
      target: { agentId: 'codex' },
      selection: {},
      applySelectedAuthGeneration: applyConnectedServiceAuthGeneration,
      materializeNativeAuth: vi.fn(async () => ({ status: 'verified', providerAccountId: 'acct-work' })),
    })).resolves.toEqual({
      applied: false,
      reason: 'refresh_bridge_selection_update_failed',
    });
    expect(applyConnectedServiceAuthGeneration).toHaveBeenCalledOnce();
  });

  it('asks for a restart when the running Session has no app-server left', async () => {
    await expect(createCodexConnectedServiceRuntimeAuthAdapter().hotApply({
      target: { agentId: 'codex' },
      selection: {},
      applySelectedAuthGeneration: async () => ({ ok: false, errorCode: 'session_runtime_unavailable', error: 'gone' }),
      materializeNativeAuth: vi.fn(async () => ({ status: 'verified', providerAccountId: 'acct-work' })),
    })).resolves.toEqual({ applied: false, reason: 'session_runtime_unavailable', recovery: 'restart_resume' });
  });

  it('requires host-owned auth-store persistence after direct live apply', async () => {
    const applyConnectedServiceAuthGeneration = vi.fn(async () => ({
      ok: true,
      appliedVia: 'direct_live_hot_auth',
      activeAccountId: 'acct-work',
      durability: {
        persisted: false,
        errorCode: 'auth_store_persistence_failed_after_live_apply',
      },
    }));
    const adapter = createCodexConnectedServiceRuntimeAuthAdapter();

    await expect(adapter.hotApply({
      target: { agentId: 'codex' },
      selection: {},
      applySelectedAuthGeneration: applyConnectedServiceAuthGeneration,
      materializeNativeAuth: vi.fn(async () => ({
        status: 'unavailable',
        retryable: true,
        reason: 'runtime_apply_persistence_unavailable',
      })),
    })).resolves.toEqual({
      applied: true,
      status: 'failed',
      reason: 'runtime_apply_persistence_unavailable',
    });
    expect(applyConnectedServiceAuthGeneration).toHaveBeenCalledOnce();
  });


  it('combines named provider-account and typed native-auth evidence', async () => {
    await expect(createCodexConnectedServiceRuntimeAuthAdapter().verifyActiveAccount({
      target: { agentId: 'codex' },
      selection: {
        sourceProviderAccountId: 'acct-work',
        sourceAccountLabel: 'work@example.test',
      },
      readProviderAccount: vi.fn(async () => ({ account: { email: 'work@example.test' } })),
      inspectNativeAuth: vi.fn(async () => ({
        status: 'mismatch',
        expectedProviderAccountId: 'acct-work',
        actualProviderAccountId: 'acct-other',
        retryable: true,
        reason: 'provider_account_auth_store_mismatch',
      })),
    })).resolves.toEqual({
      status: 'mismatch',
      expectedProviderAccountId: 'acct-work',
      actualProviderAccountId: 'acct-other',
      retryable: true,
      reason: 'provider_account_auth_store_conflict',
    });
  });

  it('encodes and inspects auth.json only through the pure native-auth codec', () => {
    const credential = buildCodexCredential();
    const codec = createCodexConnectedAccountNativeAuthCodec();
    const materialized = codec.materialize({
      credential,
      selection: { serviceId: 'openai-codex', profileId: 'work' },
    });
    expect(materialized.files).toEqual({ 'auth.json': expect.any(Uint8Array) });
    expect(JSON.parse(new TextDecoder().decode(materialized.files['auth.json']))).toMatchObject({
      auth_mode: 'chatgptAuthTokens',
      access_token: 'access',
      refresh_token: '',
      tokens: { access_token: 'access', refresh_token: '', account_id: 'acct-work' },
    });
    expect(codec.inspect({
      credential,
      selection: { serviceId: 'openai-codex', profileId: 'work' },
      files: materialized.files,
    })).toMatchObject({
      status: 'verified',
      providerAccountId: 'acct-work',
    });
    for (const contents of [
      { tokens: { account_id: 'acct-work' } },
      { ...JSON.parse(new TextDecoder().decode(materialized.files['auth.json'])), tokens: {
        access_token: 'newer-access', refresh_token: '', id_token: 'newer-id', account_id: 'acct-work',
      } },
    ]) {
      expect(codec.inspect({ credential, selection: { serviceId: 'openai-codex', profileId: 'work' },
        files: { 'auth.json': new TextEncoder().encode(JSON.stringify(contents)) },
      })).toMatchObject({ status: 'mismatch', reason: 'provider_account_auth_store_mismatch' });
    }
  });
});
