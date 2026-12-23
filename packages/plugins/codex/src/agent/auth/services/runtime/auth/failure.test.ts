import { describe, expect, it } from 'vitest';

import { classifyCodexConnectedServiceAuthFailure } from './failure.js';

describe('classifyCodexConnectedServiceAuthFailure', () => {
  it('preserves the reset on a managed Meta terminal quota refusal', () => {
    expect(classifyCodexConnectedServiceAuthFailure({
      error: { error: { code: 'insufficient_quota', type: 'rate_limit_error', resets_at: 1794787200 } },
      serviceId: 'happier.agent.muse/muse-account', profileId: 'member', groupId: null,
      providerErrorPath: true,
    })).toMatchObject({ kind: 'usage_limit', limitCategory: 'usage_limit', resetsAtMs: 1794787200000 });
  });
  it('preserves provider timing on an already classified usage-limit path without changing milliseconds to seconds', () => {
    expect(classifyCodexConnectedServiceAuthFailure({
      providerErrorPath: true,
      genericRuntimeIssueSource: 'usage_limit',
      error: { error: { message: 'Request failed', resetsAtMs: 10_000_000_000, retryAfterMs: 1_250 } },
      serviceId: 'openai-codex', profileId: 'member', groupId: 'pool',
    })).toMatchObject({ kind: 'usage_limit', resetsAtMs: 10_000_000_000, retryAfterMs: 1_250 });
  });

  it('normalizes native serverOverloaded evidence without relying on provider prose', () => {
    expect(
      classifyCodexConnectedServiceAuthFailure({
        providerErrorPath: true,
        error: {
          turn: {
            error: {
              codexErrorInfo: 'serverOverloaded',
              message: 'Request failed',
              retry_after_ms: 1500,
            },
          },
        },
        serviceId: 'openai-codex',
        profileId: 'work',
        groupId: 'pool',
      }),
    ).toMatchObject({
      kind: 'capacity',
      limitCategory: 'capacity',
      quotaScope: 'provider',
      retryAfterMs: 1500,
    });
  });
  it.each([
    "model 'gpt-6.1-sol' is not enabled in rustponsesapi",
    'The gpt-6.1-sol model is not available for your account.',
  ])(
    'classifies account model eligibility errors only on provider error paths: %s',
    (message) => {
      const input = {
        error: new Error(message),
        serviceId: 'openai-codex',
        profileId: 'account',
        groupId: 'happier',
      };
      expect(
        classifyCodexConnectedServiceAuthFailure({
          ...input,
          providerErrorPath: true,
        }),
      ).toMatchObject({
        kind: 'plan',
        limitCategory: 'plan_invalid',
        quotaScope: 'model',
        providerLimitId: 'gpt-6.1-sol',
      });
      expect(
        classifyCodexConnectedServiceAuthFailure({
          ...input,
          providerErrorPath: false,
        }),
      ).toBeNull();
    },
  );

  it('classifies ChatGPT account model incompatibility as plan-invalid recovery evidence', () => {
    const result = classifyCodexConnectedServiceAuthFailure({
      providerErrorPath: true,
      error: {
        error: {
          type: 'invalid_request_error',
          message:
            "The 'gpt-5.6-sol' model is not supported when using Codex with a ChatGPT account.",
        },
      },
      serviceId: 'openai-codex',
      profileId: 'free-account',
      groupId: 'happier',
    });

    expect(result).toMatchObject({
      kind: 'plan',
      limitCategory: 'plan_invalid',
      quotaScope: 'model',
      providerLimitId: 'gpt-5.6-sol',
      source: 'structured_provider_error',
    });

    expect(
      classifyCodexConnectedServiceAuthFailure({
        providerErrorPath: true,
        error: new Error(
          'Codex process error: CodexAppServerTurnFailure: {"type":"error","status":400,"error":{"type":"invalid_request_error","message":"The \'gpt-5.6-sol\' model is not supported when using Codex with a ChatGPT account."}}',
        ),
        serviceId: 'openai-codex',
        profileId: 'free-account',
        groupId: 'happier',
      }),
    ).toMatchObject({
      kind: 'plan',
      quotaScope: 'model',
      providerLimitId: 'gpt-5.6-sol',
    });
  });

  it('classifies a sanitized host diagnostic from its retained model-entitlement evidence', () => {
    const diagnostic = {
      code: 'provider_model_not_found',
      severity: 'error',
      message:
        "The connected account cannot use model 'gpt-6.1-sol'. Choose another model.",
      details: {
        v: 1,
        source: 'provider',
        runtimeAuthClassification: {
          kind: 'plan',
          limitCategory: 'plan_invalid',
          quotaScope: 'model',
          providerLimitId: 'gpt-6.1-sol',
          serviceId: 'openai-codex',
          profileId: 'member-a',
          groupId: 'happier',
          groupGeneration: 9,
          expectedCredentialRevision: 'csr_abcdefghijklmnopqrstuv',
          source: 'structured_provider_error',
        },
      },
    };
    const input = {
      error: diagnostic,
      serviceId: 'happier.agent.codex/openai-codex',
      profileId: 'member-a',
      groupId: 'happier',
    };
    expect(
      classifyCodexConnectedServiceAuthFailure({
        ...input,
        providerErrorPath: true,
      }),
    ).toMatchObject({
      kind: 'plan',
      limitCategory: 'plan_invalid',
      quotaScope: 'model',
      providerLimitId: 'gpt-6.1-sol',
      serviceId: 'happier.agent.codex/openai-codex',
      profileId: 'member-a',
      groupId: 'happier',
      groupGeneration: 9,
      expectedCredentialRevision: 'csr_abcdefghijklmnopqrstuv',
    });
    expect(
      classifyCodexConnectedServiceAuthFailure({
        ...input,
        providerErrorPath: false,
      }),
    ).toBeNull();
    // Retained evidence only carries the model refusal; other kinds keep their own closed evidence.
    expect(
      classifyCodexConnectedServiceAuthFailure({
        ...input,
        providerErrorPath: true,
        error: {
          ...diagnostic,
          code: 'codex_turn_failed',
          message: 'Codex turn failed.',
          details: {
            runtimeAuthClassification: {
              ...diagnostic.details.runtimeAuthClassification,
              kind: 'auth_expired',
              limitCategory: 'auth_invalid',
            },
          },
        },
      }),
    ).toBeNull();
  });

  it('recognizes structured usage-limit failures and extracts provider metadata', () => {
    const result = classifyCodexConnectedServiceAuthFailure({
      providerErrorPath: true,
      error: {
        error: {
          message: 'Usage limit reached',
          codexErrorInfo: 'UsageLimitExceeded',
          resets_at: '2026-05-17T15:30:00.000Z',
          retry_after_ms: 90_000,
          plan_type: 'plus',
          rate_limits: { primary: { used_percent: 100 } },
        },
      },
      serviceId: 'openai-codex',
      profileId: 'work',
      groupId: 'pool',
      sourceAccountIdentity: {
        providerAccountId: 'acct_source',
        accountLabel: 'source@example.test',
        groupGeneration: 42,
        credentialRevision: 'csr_abcdefghijklmnopqrstuv',
        credentialFingerprint: 'sha256:1234abcd',
      },
    });

    expect(result).toMatchObject({
      kind: 'usage_limit',
      limitCategory: 'usage_limit',
      serviceId: 'openai-codex',
      profileId: 'work',
      groupId: 'pool',
      resetsAtMs: Date.parse('2026-05-17T15:30:00.000Z'),
      retryAfterMs: 90_000,
      planType: 'plus',
      rateLimits: { primary: { used_percent: 100 } },
      source: 'structured_provider_error',
      recoveryAction: { kind: 'quota_recovery_required' },
      sourceProviderAccountId: 'acct_source',
      sourceAccountLabel: 'source@example.test',
      groupGeneration: 42,
      expectedCredentialRevision: 'csr_abcdefghijklmnopqrstuv',
      failingAccessTokenFingerprint: 'sha256:1234abcd',
    });
  });

  it('uses the published numeric-epoch threshold for structured reset evidence', () => {
    expect(
      classifyCodexConnectedServiceAuthFailure({
        providerErrorPath: true,
        error: {
          error: {
            codexErrorInfo: 'UsageLimitExceeded',
            resets_at: 10_000_000_000,
          },
        },
        serviceId: 'openai-codex',
        profileId: 'work',
        groupId: null,
      }),
    ).toMatchObject({
      kind: 'usage_limit',
      resetsAtMs: 10_000_000_000_000,
    });
  });

  it('drops malformed credential fingerprints from connected-service failure evidence', () => {
    const result = classifyCodexConnectedServiceAuthFailure({
      providerErrorPath: true,
      error: {
        error: {
          message: 'Usage limit reached',
          codexErrorInfo: 'UsageLimitExceeded',
        },
      },
      serviceId: 'openai-codex',
      profileId: 'work',
      groupId: 'pool',
      sourceAccountIdentity: {
        providerAccountId: 'acct_source',
        credentialFingerprint: 'token-secret',
      },
    });

    expect(result).not.toHaveProperty('failingAccessTokenFingerprint');
  });

  it('recognizes structured Codex usage-limit code variants', () => {
    expect(
      classifyCodexConnectedServiceAuthFailure({
        providerErrorPath: true,
        error: {
          error: {
            codexErrorInfo: 'usageLimitExceeded',
            message: 'request failed',
          },
        },
        serviceId: 'openai-codex',
        profileId: 'work',
        groupId: 'pool',
      }),
    ).toMatchObject({
      kind: 'usage_limit',
      source: 'structured_provider_error',
    });

    expect(
      classifyCodexConnectedServiceAuthFailure({
        providerErrorPath: true,
        error: {
          error: {
            code: 'usage_limit_reached',
            message: 'request failed',
          },
        },
        serviceId: 'openai-codex',
        profileId: 'work',
        groupId: 'pool',
      }),
    ).toMatchObject({
      kind: 'usage_limit',
      source: 'structured_provider_error',
    });

    expect(
      classifyCodexConnectedServiceAuthFailure({
        providerErrorPath: true,
        error: {
          error: {
            code: 'UsageLimitReached',
            message: 'request failed',
          },
        },
        serviceId: 'openai-codex',
        profileId: 'work',
        groupId: 'pool',
      }),
    ).toMatchObject({
      kind: 'usage_limit',
      source: 'structured_provider_error',
    });
  });

  it('does not treat ambiguous full-date retry wording as authoritative reset metadata', () => {
    const now = new Date(2026, 4, 27, 7, 20, 0, 0).getTime();

    const result = classifyCodexConnectedServiceAuthFailure({
      providerErrorPath: true,
      error: {
        error: {
          message:
            "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at May 30th, 2026 10:23 PM.",
          codexErrorInfo: 'UsageLimitExceeded',
          plan_type: 'plus',
        },
      },
      serviceId: 'openai-codex',
      profileId: 'leeroy',
      groupId: 'happier',
      nowMs: now,
    });

    expect(result).toMatchObject({
      kind: 'usage_limit',
      resetsAtMs: null,
      retryAfterMs: null,
      source: 'structured_provider_error',
    });
  });

  it('recognizes the observed Codex usage-limit message only on provider error paths', () => {
    const message =
      "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 5:27 PM.";

    expect(
      classifyCodexConnectedServiceAuthFailure({
        providerErrorPath: true,
        error: new Error(message),
        serviceId: 'openai-codex',
        profileId: 'work',
        groupId: null,
      }),
    ).toMatchObject({
      kind: 'usage_limit',
      limitCategory: 'usage_limit',
      source: 'stable_provider_message',
    });

    expect(
      classifyCodexConnectedServiceAuthFailure({
        providerErrorPath: false,
        error: new Error(message),
        serviceId: 'openai-codex',
        profileId: 'work',
        groupId: null,
      }),
    ).toBeNull();
  });

  it('routes temporary provider throttles as retry controls instead of usage-limit fallback', () => {
    const result = classifyCodexConnectedServiceAuthFailure({
      providerErrorPath: true,
      error: {
        error: {
          message:
            'API Error: Server is temporarily limiting requests (not your usage limit) · Rate limited',
          retry_after_ms: 2_500,
        },
      },
      serviceId: 'openai-codex',
      profileId: 'work',
      groupId: 'pool',
    });

    expect(result).toMatchObject({
      kind: 'temporary_throttle',
      limitCategory: 'rate_limit',
      retryAfterMs: 2_500,
      source: 'structured_provider_error',
    });
  });

  it('classifies provider-scoped model capacity for durable retry recovery', () => {
    expect(
      classifyCodexConnectedServiceAuthFailure({
        providerErrorPath: true,
        error: {
          turn: {
            error: {
              message:
                'Selected model is at capacity. Please try a different model.',
              codexErrorInfo: 'other',
            },
          },
        },
        serviceId: 'openai-codex',
        profileId: 'work',
        groupId: 'pool',
      }),
    ).toMatchObject({
      kind: 'capacity',
      limitCategory: 'capacity',
      quotaScope: 'provider',
      connectedServiceRecovery: 'available',
      serviceId: 'openai-codex',
      profileId: 'work',
      groupId: 'pool',
      source: 'structured_provider_error',
    });
  });

  it('classifies revoked application network permission as a transient provider failure', () => {
    expect(
      classifyCodexConnectedServiceAuthFailure({
        providerErrorPath: true,
        error: new Error(
          'Fatal error: application network permission was revoked',
        ),
        serviceId: 'openai-codex',
        profileId: 'work',
        groupId: 'pool',
      }),
    ).toMatchObject({
      kind: 'capacity',
      limitCategory: 'capacity',
      quotaScope: 'provider',
    });
  });

  it('does not treat ambiguous local-time retry wording as authoritative reset metadata', () => {
    const now = new Date(2026, 4, 17, 16, 0, 0, 0).getTime();

    expect(
      classifyCodexConnectedServiceAuthFailure({
        providerErrorPath: true,
        error: new Error(
          "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 5:27 PM.",
        ),
        serviceId: 'openai-codex',
        profileId: 'work',
        groupId: null,
        nowMs: now,
      }),
    ).toMatchObject({
      kind: 'usage_limit',
      resetsAtMs: null,
      source: 'stable_provider_message',
    });
  });

  it('does not treat ambiguous full-date retry wording as authoritative reset metadata', () => {
    const now = new Date(2026, 4, 17, 16, 0, 0, 0).getTime();

    expect(
      classifyCodexConnectedServiceAuthFailure({
        providerErrorPath: true,
        error: new Error(
          "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at May 27th, 2026 3:55 PM.",
        ),
        serviceId: 'openai-codex',
        profileId: 'work',
        groupId: null,
        nowMs: now,
      }),
    ).toMatchObject({
      kind: 'usage_limit',
      resetsAtMs: null,
      source: 'stable_provider_message',
    });
  });

  it('recognizes account-changed auth failures', () => {
    const result = classifyCodexConnectedServiceAuthFailure({
      providerErrorPath: true,
      error: {
        turn: {
          error: {
            message:
              'Your access token could not be refreshed because you have since logged out or signed in to another account. Please sign in again.',
            codex_error_info: 'Unauthorized',
          },
        },
      },
      serviceId: 'openai-codex',
      profileId: 'work',
      groupId: 'pool',
    });

    expect(result).toMatchObject({
      kind: 'account_changed',
      source: 'structured_provider_error',
    });
  });

  const unauthorized = 'unexpected status 401 Unauthorized: Encountered invalidated oauth token for user, failing request';

  it.each([
    ['code', { message: unauthorized, code: 'token_revoked' }],
    ['codexErrorInfo', { message: unauthorized, codexErrorInfo: 'token_revoked' }],
    // What codex-cli 0.177.3 sends: its TurnError has no code, and the formatted message ends with it.
    ['the native message', {
      message: `${unauthorized}, url: https://chatgpt.com/backend-api/codex/responses, request id: req-1, auth error code: token_revoked`,
      codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } },
    }],
  ] as const)(
    'retains a compact OAuth withdrawal reported in %s',
    (_field, error) => {
      const result = classifyCodexConnectedServiceAuthFailure({
        providerErrorPath: true,
        error: {
          turn: {
            error,
          },
        },
        serviceId: 'openai-codex',
        profileId: 'work',
        groupId: 'pool',
      });

      expect(result).toMatchObject({
        kind: 'auth_expired',
        limitCategory: 'auth_invalid',
        providerAccessWithdrawn: true,
      });
    },
  );

  it('classifies Codex workspace routing discovery 401 as authentication failure', () => {
    const result = classifyCodexConnectedServiceAuthFailure({
      providerErrorPath: true,
      error: {
        turn: {
          error: {
            message: 'workspace routing discovery unauthorized (401)',
            codex_error_info: 'other',
          },
        },
      },
      serviceId: 'openai-codex',
      profileId: null,
      groupId: null,
    });

    expect(result).toMatchObject({
      kind: 'auth_expired',
      limitCategory: 'auth_invalid',
      source: 'structured_provider_error',
    });
    expect(result).not.toHaveProperty('providerAccessWithdrawn');
  });

  it('recognizes revoked refresh token wording observed from Codex app-server refresh failures', () => {
    const result = classifyCodexConnectedServiceAuthFailure({
      providerErrorPath: true,
      error: {
        error: {
          message:
            'Your access token could not be refreshed because your refresh token was revoked. Please log out and sign in again.',
        },
      },
      serviceId: 'openai-codex',
      profileId: 'batiplus',
      groupId: 'happier',
    });

    expect(result).toMatchObject({
      kind: 'refresh_failed',
      limitCategory: 'auth_invalid',
      serviceId: 'openai-codex',
      profileId: 'batiplus',
      groupId: 'happier',
      source: 'structured_provider_error',
    });
  });

  it.each([
    [
      'JSON-RPC data envelope',
      {
        code: -32603,
        message: 'request rejected: Bearer sk-private-json-rpc',
        data: {
          error: {
            code: 'token_revoked',
            codexErrorInfo: 'Unauthorized',
            message: 'access token revoked: sk-private-json-rpc',
          },
        },
      },
      'sk-private-json-rpc',
      true,
    ],
    [
      'unauthenticated application error',
      Object.assign(
        new Error('Unauthenticated: Bearer sk-private-unauthenticated'),
        {
          code: 'unauthenticated',
        },
      ),
      'sk-private-unauthenticated',
      undefined,
    ],
    [
      'JSON-RPC data message envelope',
      Object.assign(new Error('request rejected before admission'), {
        code: -32603,
        data: {
          error: {
            message:
              'Encountered invalidated oauth token for user: sk-private-data-message',
          },
        },
      }),
      'sk-private-data-message',
      undefined,
    ],
  ] as const)(
    'classifies the canonical app-server auth input %s without retaining raw error material',
    (_label, error, secret, withdrawal) => {
      const result = classifyCodexConnectedServiceAuthFailure({
        providerErrorPath: true,
        error,
        serviceId: 'openai-codex',
        profileId: 'work',
        groupId: 'pool',
      });

      expect(result).toMatchObject({
        kind: 'auth_expired',
        limitCategory: 'auth_invalid',
        source: 'structured_provider_error',
      });
      expect(result?.providerAccessWithdrawn).toBe(withdrawal);
      expect(JSON.stringify(result)).not.toContain(secret);
      expect(JSON.stringify(result)).not.toContain('Bearer');
    },
  );
});
