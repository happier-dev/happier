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
});
