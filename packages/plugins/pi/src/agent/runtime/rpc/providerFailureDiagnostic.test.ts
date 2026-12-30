import { describe, expect, it } from 'vitest';

import {
  buildPiProviderFailureLogEvidence,
  readPiProviderFailureDiagnostic,
  readPiPromptRejectionDiagnostic,
} from './providerFailureDiagnostic';

describe('readPiProviderFailureDiagnostic', () => {
  it.each([[119, 'rate_limit'], [120, 'usage_limit'], [5394, 'usage_limit']])(
    'projects the provider’s %s-second retry-after for the selected OpenAI key as %s',
    (seconds, limitCategory) => {
      const error = {
        error: {
          code: 'rate_limit_exceeded',
          message: `Rate limit reached for gpt-4.1 on requests per day. Please try again in ${seconds}s.`,
        },
        headers: { 'retry-after': String(seconds) },
      };
      const message = { role: 'assistant', provider: 'openai', stopReason: 'error',
        errorMessage: `429 ${JSON.stringify(error)}` };
      const services = new Map([['openai', 'happier.voice.openai/openai' as const]]);
      expect(readPiProviderFailureDiagnostic({ type: 'message_end', message }, services)).toMatchObject({
        usageLimit: { limitCategory, retryAfterMs: seconds * 1_000,
          connectedService: { serviceId: 'happier.voice.openai/openai' } },
      });
    },
  );

  it('uses the rounded delay in Pi’s ChatGPT refusal only as a fallback', () => {
    const message = {
      role: 'assistant', provider: 'openai-codex', stopReason: 'error', content: [],
      errorMessage: 'You have hit your ChatGPT usage limit (plus plan). Try again in ~3 min.',
    };
    const services = new Map([['openai-codex', 'happier.agent.codex/openai-codex' as const]]);
    expect(readPiProviderFailureDiagnostic({ type: 'message_end', message }, services)).toMatchObject({
      piRetryable: false,
      usageLimit: {
        limitCategory: 'usage_limit', quotaScope: 'account', retryAfterMs: 180_000,
        connectedService: { serviceId: 'happier.agent.codex/openai-codex' },
      },
    });
    expect(readPiProviderFailureDiagnostic({ type: 'message_end', message })?.usageLimit).toBeUndefined();
  });

  // A4 r1115f retained invalid_api_key without an HTTP status. Credential fully redacted.
  it.each([
    { message: '[REDACTED]', type: 'invalid_request_error', param: null, code: 'invalid_api_key' },
    { error: { code: 'invalid_api_key', type: 'invalid_request_error', param: null,
      message: 'Incorrect API key provided: [REDACTED].' } },
    { type: 'error', code: 'invalid_api_key', param: null, message: 'Request rejected' },
  ])('projects OpenAI credential refusals without relying on status or prose', (body) => {
    const errorMessage = JSON.stringify(body);
    expect(readPiProviderFailureDiagnostic({ type: 'message_end', message: {
      role: 'assistant', provider: 'openai', model: 'gpt-4.1-nano',
      stopReason: 'error', errorMessage,
    } })).toMatchObject({ code: 'invalid_api_key', piRetryable: false,
      failureCause: { phase: 'authentication', failureReason: 'authentication_required',
        providerErrorCode: 'invalid_api_key' } });
    expect(readPiPromptRejectionDiagnostic(errorMessage)?.failureCause).toMatchObject({
      failureReason: 'authentication_required', providerErrorCode: 'invalid_api_key',
    });
  });

  it.each(['API_KEY_INVALID', 'INVALID_ARGUMENT'])('decodes the Google SDK HTTP 400 wrapper with reason %s', (reason) => {
    // Native row 31: error.message is the JSON body inside the SDK's HTTP envelope.
    const errorMessage = JSON.stringify({ error: { message: JSON.stringify({ error: {
      code: 400, message: '[REDACTED]', status: 'INVALID_ARGUMENT', details: [
        { '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason,
          domain: '[REDACTED]', metadata: { service: '[REDACTED]' } },
        { '@type': 'type.googleapis.com/google.rpc.LocalizedMessage', locale: 'en-US', message: '[REDACTED]' },
      ],
    } }), code: 400, status: 'Bad Request' } });
    const diagnostic = readPiProviderFailureDiagnostic({ type: 'message_end', message: {
      role: 'assistant', provider: 'google', model: 'gemini-2.5-flash', stopReason: 'error', errorMessage,
    } });
    expect(diagnostic?.failureCause).toMatchObject(reason === 'API_KEY_INVALID'
      ? { phase: 'authentication', failureReason: 'authentication_required', providerErrorCode: reason, httpStatus: 400 }
      : { failureReason: 'unknown', httpStatus: 400 });
  });

  it('does not classify unrelated OpenAI request errors as authentication', () => {
    expect(readPiProviderFailureDiagnostic({ type: 'message_end', message: {
      role: 'assistant', stopReason: 'error', errorMessage: JSON.stringify({ error: {
        code: 'invalid_request_error', type: 'invalid_request_error', message: 'Request rejected',
      } }),
    } })?.failureCause).toMatchObject({ failureReason: 'unknown' });
  });

  it.each([[401, 'authentication_required'], [403, 'unknown']])('CC6 projects a code-less HTTP %s through the shared cause owner', (status, failureReason) => {
    const record = { type: 'turn_failed', errorMessage: `${status} Provider refused the request` };
    expect(readPiProviderFailureDiagnostic(record)).toMatchObject({ failureCause: { failureReason, httpStatus: status } });
    expect(readPiPromptRejectionDiagnostic(record.errorMessage)).toMatchObject({ failureCause: { failureReason, httpStatus: status } });
  });

  it('retains the code-less direct Responses refusal emitted by managed Pi 1.8', () => {
    const errorMessage = 'happier-provider API error (401): {"message":"Fixture authentication refused"}';
    const record = {
      type: 'message_end',
      message: { role: 'assistant', provider: 'happier-provider', api: 'openai-responses',
        stopReason: 'error', errorMessage },
    };
    expect(readPiProviderFailureDiagnostic(record)?.failureCause).toMatchObject({
      phase: 'authentication', failureReason: 'authentication_required', httpStatus: 401,
    });
  });

  it.each([
    ['github-copilot', 403, 'Forbidden: 403 Forbidden. For more on scraping GitHub and how it may affect your rights, please review our Terms of Service (https://docs.github.com/en/site-policy/github-terms/github-terms-of-service).'],
    ['openai-codex', 401, 'Unauthorized'],
    ['anthropic', 400, 'invalid_grant'],
  ] as const)('reports a refused %s sign-in renewal as a sign-in fault with its HTTP status', (provider, status, detail) => {
    // Row38's sanitized native refusal: Pi wraps the upstream response before RPC delivery.
    const errorMessage = `OAuth refresh failed for ${provider}: ${status} ${detail}`;
    const diagnostic = readPiProviderFailureDiagnostic({ type: 'message_end', message: {
      role: 'assistant', provider, stopReason: 'error', errorMessage,
    } });
    const signInFault = { code: 'provider_endpoint_auth_required', piRetryable: false,
      failureCause: { phase: 'authentication', failureReason: 'authentication_required', httpStatus: status } };
    expect(diagnostic).toMatchObject({ ...signInFault, sanitizedPreview: errorMessage });
    expect(readPiPromptRejectionDiagnostic(errorMessage)).toMatchObject(signInFault);
  });

  it.each([[429, 'rate_limit'], [503, 'unknown']])('does not call a sign-in renewal answered with HTTP %s a sign-in fault', (status, failureReason) => {
    const errorMessage = `OAuth refresh failed for github-copilot: ${status} Try again later`;
    const outage = { code: 'pi_provider_session_error',
      failureCause: { failureReason, httpStatus: status } };
    expect(readPiProviderFailureDiagnostic({ type: 'message_end', message: {
      role: 'assistant', provider: 'github-copilot', stopReason: 'error', errorMessage,
    } })).toMatchObject(outage);
    expect(readPiPromptRejectionDiagnostic(errorMessage)).toMatchObject(outage);
  });

  it('preserves and classifies provider timeouts as retryable', () => {
    expect(readPiProviderFailureDiagnostic({
      type: 'message_end',
      message: {
        role: 'assistant',
        provider: 'meta',
        model: 'muse-spark-1.3-contributor',
        stopReason: 'error',
        errorMessage: 'Request timed out.',
      },
    })).toEqual({
      classification: 'pi_provider_failure',
      code: 'provider_timeout',
      sanitizedPreview: 'Request timed out.',
      piRetryable: true,
      failureCause: expect.objectContaining({ phase: 'turn', failureReason: 'unknown' }),
    });
  });

  it('preserves safe structured fields from a Pi turn_failed record without an assistant message', () => {
    expect(readPiProviderFailureDiagnostic({
      type: 'turn_failed',
      code: 'rate_limit_exceeded',
      status: 429,
      detail: 'Service temporarily unavailable. Please retry.',
    })).toEqual({
      classification: 'pi_provider_failure',
      code: 'rate_limit_exceeded',
      sanitizedPreview: 'Service temporarily unavailable. Please retry.',
      piRetryable: true,
      failureCause: expect.objectContaining({ phase: 'turn', failureReason: 'unknown', httpStatus: 429 }),
    });
  });

  it.each([
    ['happier_broker_bridge_status_500', true],
    ['happier_broker_bridge_status_401', false],
  ] as const)('classifies internal Connected Service broker status %s with retryable=%s', (
    brokerStatus,
    piRetryable,
  ) => {
    expect(readPiProviderFailureDiagnostic({
      type: 'message_end',
      message: {
        role: 'assistant',
        provider: 'openai-codex',
        stopReason: 'error',
        errorMessage: `OAuth refresh failed for openai-codex: ${brokerStatus}`,
      },
    })).toMatchObject({ piRetryable });
  });

  it('redacts secrets in nested Pi turn_failed diagnostics', () => {
    const diagnostic = readPiProviderFailureDiagnostic({
      type: 'turn_failed',
      error: {
        code: 'provider_auth_failed',
        message: 'Credential sk-proj-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa was rejected',
      },
    });

    expect(diagnostic).toEqual({
      classification: 'pi_provider_failure',
      code: 'provider_auth_failed',
      sanitizedPreview: 'Credential [REDACTED] was rejected',
      piRetryable: false,
      failureCause: expect.objectContaining({ phase: 'turn', failureReason: 'unknown' }),
    });
    expect(JSON.stringify(diagnostic)).not.toContain('sk-proj-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
  });

  it('projects provider/model/status context without logging content or raw error bodies', () => {
    const evidence = buildPiProviderFailureLogEvidence({
      type: 'message_end',
      status: 401,
      secret: 'must not escape',
      message: {
        role: 'assistant',
        provider: 'openai-codex',
        model: 'gpt-5.6-luna',
        stopReason: 'error',
        content: [{ type: 'text', text: 'private prompt' }],
        errorMessage: 'Credential sk-proj-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa failed',
      },
    });

    expect(evidence).toEqual({
      record: { type: 'message_end', status: 401 },
      messageShape: {
        role: 'assistant',
        provider: 'openai-codex',
        model: 'gpt-5.6-luna',
        stopReason: 'error',
      },
    });
    expect(JSON.stringify(evidence)).not.toContain('private prompt');
    expect(JSON.stringify(evidence)).not.toContain('sk-proj-');
    expect(JSON.stringify(evidence)).not.toContain('must not escape');
  });

  it('preserves canonical slash-qualified model identifiers in safe log evidence', () => {
    expect(buildPiProviderFailureLogEvidence({
      type: 'message_end',
      provider: 'meta',
      model: 'meta/muse-spark-1.3-contributor',
      message: {
        role: 'assistant',
        provider: 'zai',
        modelId: 'zai/glm-5.3-flash',
        stopReason: 'error',
      },
    })).toEqual({
      record: {
        type: 'message_end',
        provider: 'meta',
        model: 'meta/muse-spark-1.3-contributor',
      },
      messageShape: {
        role: 'assistant',
        provider: 'zai',
        modelId: 'zai/glm-5.3-flash',
        stopReason: 'error',
      },
    });
  });

  it.each([
    '429 {"error":{"code":"rate_limit_error","message":"Too many requests"}}',
    '529 {"error":{"code":"overloaded_error","message":"Provider overloaded"}}',
    'Request timed out.',
  ])('marks an explicit pre-acceptance transient Provider rejection retryable: %s', (message) => {
    expect(readPiPromptRejectionDiagnostic(new Error(message))).toMatchObject({
      classification: 'pi_provider_failure',
      piRetryable: true,
    });
  });

  it('keeps an explicit pre-acceptance authentication rejection non-retryable', () => {
    expect(readPiPromptRejectionDiagnostic(new Error(
      '401 {"error":{"code":"invalid_api_key","message":"Invalid credential"}}',
    ))).toMatchObject({
      classification: 'pi_provider_failure',
      piRetryable: false,
    });
  });

  it('gives the person only the first line of what the provider said, for a refused and a failed turn', () => {
    const errorMessage = `400 ${JSON.stringify({ error: { message: 'The request is empty.\nSecond line of the vendor.' } })}`;
    const causes = [readPiProviderFailureDiagnostic({ type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage } }),
      readPiPromptRejectionDiagnostic(errorMessage)].map(diagnostic => diagnostic?.failureCause);
    expect(causes).toMatchObject([{ providerErrorMessage: 'The request is empty.' }, { providerErrorMessage: 'The request is empty.' }]);
  });
});
