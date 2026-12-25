import { describe, expect, it } from 'vitest';

import { KILO_ACP_RUNTIME_DEFINITION } from './definition.js';

describe('Kilo ACP runtime definition', () => {
  it('preserves Kilo-owned model, timeout, inference, stderr, and MCP policy', () => {
    expect(KILO_ACP_RUNTIME_DEFINITION).toMatchObject({
      modelConfigOptionId: 'model',
      timeouts: expect.any(Object),
      toolNameInference: {
        hintInputFields: ['tool_name', 'toolName', 'name', 'title', 'description'],
        investigationToolIdPatterns: ['task'],
        investigationToolKinds: ['task'],
      },
      stderrRules: {
        statusErrors: expect.arrayContaining([
          expect.objectContaining({
            includes: ['failed to install', 'plugin'],
            detail: 'Kilo failed to install required plugins. Re-run `kilo` from your terminal to complete setup, then retry.',
          }),
        ]),
      },
      mcp: { policy: 'pass_through' },
    });
    expect(KILO_ACP_RUNTIME_DEFINITION).not.toHaveProperty('permissionOptionSelection');
    expect(KILO_ACP_RUNTIME_DEFINITION.stderrRules.statusErrors)
      .not.toEqual(expect.arrayContaining([expect.objectContaining({ detail: expect.stringContaining('Authentication error') })]));
    expect(KILO_ACP_RUNTIME_DEFINITION.stderrRules.authenticationErrorDetail)
      .toBe('Authentication error. Configure Kilo credentials (for example: `kilo auth login`).');
  });

  it('names a missing Kilo sign-in when Kilo refuses a model that needs one', () => {
    const project = KILO_ACP_RUNTIME_DEFINITION.sessionUpdates.projectTerminalEvidence;
    // Kilo 7.11.2, prompt answered with a paid model and no Kilo sign-in.
    const refusal = { kind: 'request_error', code: -32603, message: 'Internal error: You need to sign in to use this model.',
      data: { service: 'session', errorName: 'APIError' } } as const;
    expect(project(refusal)).toMatchObject({ code: 'provider_endpoint_auth_required',
      message: 'You need to sign in to use this model.',
      details: { source: 'auth_error', failureCause: { failureReason: 'authentication_required' } } });
    expect(project({ ...refusal, message: 'Internal error: model unavailable' })).toBeNull();
  });

  it('says what to do next when the gateway only says that the model\'s provider failed', () => {
    // Kilo 7.11.3 on OpenRouter, HTTP 429 from the model's own host: Kilo keeps neither the status nor the host's words.
    expect(KILO_ACP_RUNTIME_DEFINITION.sessionUpdates.projectTerminalEvidence({ kind: 'request_error', code: -32603,
      message: 'Internal error: Provider returned error', data: { service: 'session', errorName: 'APIError' } }))
      .toMatchObject({ code: 'acp_turn_failed', details: { source: 'agent_session_error', failureCause: { phase: 'turn',
        providerErrorMessage: expect.stringMatching(/^Provider returned error\..*choose another model/) } } });
  });

  it('keeps a model provider that refuses for missing credit a payment refusal', () => {
    const project = KILO_ACP_RUNTIME_DEFINITION.sessionUpdates.projectTerminalEvidence;
    // Kilo 7.11.2 with a DeepSeek key whose balance is used up; DeepSeek documents this wording as HTTP 402.
    expect(project({ kind: 'request_error', code: -32603, data: { service: 'session', errorName: 'APIError' },
      message: 'Internal error: Insufficient Balance (request_id: 00000000-0000-4000-8000-000000000000)' }))
      .toMatchObject({ code: 'acp_turn_failed', details: { source: 'agent_session_error',
        failureCause: { phase: 'turn', httpStatus: 402, providerErrorMessage: 'Insufficient Balance' } } });
  });
});
