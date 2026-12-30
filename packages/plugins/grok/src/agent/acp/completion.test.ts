import { describe, expect, it, vi } from 'vitest';

import {
  GROK_PROMPT_COMPLETE_METHOD,
  GROK_PROMPT_COMPLETE_METHODS,
  handleGrokPromptComplete,
  projectGrokPromptError,
  translateGrokPromptCompletion,
} from './completion.js';

describe('Grok prompt completion', () => {
  it('redacts provider secrets before returning failed completion evidence', () => {
    const translated = translateGrokPromptCompletion({ sessionId: 'provider-1', promptId: 'turn-1',
      stopReason: 'error', agentResult: { token: 'private-provider-token', message: 'request rejected' },
    });
    expect(JSON.stringify(translated)).not.toContain('private-provider-token');
  });

  it('publishes exact canonical completion evidence for both supported spellings', () => {
    const submitCompletionEvidence = vi.fn(() => true);
    expect(GROK_PROMPT_COMPLETE_METHOD).toBe('x.ai/session/prompt_complete');
    expect(GROK_PROMPT_COMPLETE_METHODS).toEqual([
      'x.ai/session/prompt_complete', '_x.ai/session/prompt_complete',
    ]);
    expect(handleGrokPromptComplete({ sessionId: 'provider-1', promptId: 'turn-1' }, {
      method: GROK_PROMPT_COMPLETE_METHOD,
      providerSessionId: 'provider-1',
      currentTurn: { turnId: 'turn-1', submitCompletionEvidence },
    })).toBe(true);
    expect(submitCompletionEvidence).toHaveBeenCalledWith({
      providerSessionId: 'provider-1', promptId: 'turn-1', outcome: { kind: 'completed' },
    });
    expect(handleGrokPromptComplete({ sessionId: 'provider-2', promptId: 'turn-1' }, {
      method: GROK_PROMPT_COMPLETE_METHOD,
      providerSessionId: 'provider-1',
      currentTurn: { turnId: 'turn-1', submitCompletionEvidence },
    })).toBe(false);
  });

  it('leaves a detail-free rate-limit notification for the correlated prompt error', () => {
    const submitCompletionEvidence = vi.fn(() => true);
    expect(handleGrokPromptComplete({
      sessionId: 'provider-1', promptId: 'turn-1', stopReason: 'rate_limit', agentResult: null,
    }, {
      method: GROK_PROMPT_COMPLETE_METHOD,
      providerSessionId: 'provider-1',
      currentTurn: { turnId: 'turn-1', submitCompletionEvidence },
    })).toBe(false);
    expect(submitCompletionEvidence).not.toHaveBeenCalled();
  });

  it('shows a flattened free-usage refusal without inventing a reset', () => {
    expect(projectGrokPromptError({
      kind: 'request_error', code: -32003, data: null,
      message: 'API error (status 429 Too Many Requests): subscription:free-usage-exhausted: Free usage exhausted',
    })).toMatchObject({ details: {
      usageLimitEvidence: 'terminal_text',
      usageLimit: { limitCategory: 'usage_limit', quotaScope: 'account', resetAtMs: null, retryAfterMs: null },
    } });
  });

  it('keeps structured quota and reset evidence when the completion reports rate_limit', () => {
    expect(translateGrokPromptCompletion({
      sessionId: 'provider-1', promptId: 'turn-1', stopReason: 'rate_limit',
      agentResult: { status: 429, error: { code: 'organization_spend_limit_exceeded' }, resetAtMs: 2_000_000_000_000 },
    })).toMatchObject({ outcome: { kind: 'failed', diagnostic: { details: {
      usageLimit: { limitCategory: 'usage_limit', quotaScope: 'organization', resetAtMs: 2_000_000_000_000 },
    } } } });
  });

  it('reports the vendor rate limit without treating it as quota exhaustion', () => {
    expect(projectGrokPromptError({
      kind: 'request_error', code: -32003, message: 'Retry later', data: null,
    })).toMatchObject({ details: { usageLimit: { limitCategory: 'rate_limit', quotaScope: 'unknown' } } });
  });

  it('translates failure and cancellation without fabricating successful completion', () => {
    expect(translateGrokPromptCompletion({
      sessionId: 'provider-1', promptId: 'turn-1', stopReason: 'rate_limit', agentResult: { retry: true },
    })).toMatchObject({
      sessionId: 'provider-1', promptId: 'turn-1',
      outcome: { kind: 'failed', message: 'Grok prompt was rate limited: {"retry":true}',
        diagnostic: { code: 'provider_endpoint_rate_limited', severity: 'error', details: {
          v: 1, source: 'agent_status_error', usageLimit: { v: 1, limitCategory: 'rate_limit', quotaScope: 'unknown',
            recoverability: 'wait', resetAtMs: null, retryAfterMs: null },
        } },
      },
    });
    const submitCompletionEvidence = vi.fn(() => true);
    expect(handleGrokPromptComplete({
      sessionId: 'provider-1', promptId: 'turn-1', stopReason: 'error',
    }, {
      method: GROK_PROMPT_COMPLETE_METHOD,
      providerSessionId: 'provider-1',
      currentTurn: { turnId: 'turn-1', submitCompletionEvidence },
    })).toBe(true);
    expect(submitCompletionEvidence).toHaveBeenCalledWith({
      providerSessionId: 'provider-1', promptId: 'turn-1',
      outcome: { kind: 'failed', message: 'Grok prompt failed' },
    });
    expect(handleGrokPromptComplete({
      sessionId: 'provider-1', promptId: 'turn-1', stopReason: 'future_reason',
    }, {
      method: GROK_PROMPT_COMPLETE_METHOD,
      providerSessionId: 'provider-1',
      currentTurn: { turnId: 'turn-1', submitCompletionEvidence },
    })).toBe(false);
    expect(handleGrokPromptComplete({ sessionId: '', promptId: 'turn-1' }, {
      method: GROK_PROMPT_COMPLETE_METHOD,
      providerSessionId: 'provider-1',
      currentTurn: { turnId: 'turn-1', submitCompletionEvidence },
    })).toBe(false);
    expect(submitCompletionEvidence).toHaveBeenCalledTimes(1);
  });
});
