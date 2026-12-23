import { describe, expect, it } from 'vitest';

import { GEMINI_ACP_RUNTIME_DEFINITION } from './definition.js';

describe('GEMINI_ACP_RUNTIME_DEFINITION', () => {
  it('declares the provider-owned native ACP policy', () => {
    expect(GEMINI_ACP_RUNTIME_DEFINITION).toMatchObject({
      timeouts: {
        initMs: 120_000,
        idleMs: 500,
      },
      mcp: {
        policy: 'pass_through',
      },
    });
  });

  it('keeps Gemini stderr and tool-name dialects provider-owned', () => {
    expect(GEMINI_ACP_RUNTIME_DEFINITION.stderrRules?.statusErrors).toEqual([
      expect.objectContaining({
        includes: ['status 404', 'code":404'],
        detail: expect.stringContaining('Suggested models:'),
      }),
    ]);
    expect(GEMINI_ACP_RUNTIME_DEFINITION.toolNameInference).toMatchObject({
      preferLongestPattern: true,
      unknownToolNames: ['other', 'unknown', 'unknown tool', 'Unknown tool'],
      patterns: expect.arrayContaining([
        expect.objectContaining({ name: 'change_title' }),
        expect.objectContaining({ name: 'read' }),
        expect.objectContaining({ name: 'write' }),
        expect.objectContaining({ name: 'execute' }),
      ]),
    });
  });

  it('projects the CLI daily-quota terminal error as a model-scoped usage limit', () => {
    const project = GEMINI_ACP_RUNTIME_DEFINITION.sessionUpdates?.projectTerminalEvidence;
    expect(project?.({
      kind: 'request_error',
      code: 429,
      message: 'You have exhausted your daily quota on this model.',
      data: null,
    })?.details).toMatchObject({
      source: 'usage_limit',
      usageLimit: { limitCategory: 'usage_limit', quotaScope: 'model' },
    });
  });

  // Upstream gemini-cli packages/core/src/utils/googleQuotaErrors.test.ts:84-95 (MODEL_CAPACITY_EXHAUSTED, 503) and
  // :910-925 (Code Assist QUOTA_EXHAUSTED, 429); turn.ts:455-467 + acpSession.ts:552-561 send the server message as
  // RequestError(status, message) without data.
  it('projects server model capacity as provider capacity, never as the account limit', () => {
    const project = GEMINI_ACP_RUNTIME_DEFINITION.sessionUpdates?.projectTerminalEvidence;
    expect(project?.({
      kind: 'request_error',
      code: 503,
      message: 'No capacity available for model gemini-3.1-pro-preview on the server',
      data: null,
    })?.details).toMatchObject({
      source: 'agent_status_error',
      failureCause: { failureReason: 'capacity' },
      usageLimit: { limitCategory: 'capacity', quotaScope: 'provider' },
    });
  });

  it('projects the Code Assist per-model quota with its reset countdown', () => {
    const project = GEMINI_ACP_RUNTIME_DEFINITION.sessionUpdates?.projectTerminalEvidence;
    const details = project?.({
      kind: 'request_error',
      code: 429,
      message: 'You have exhausted your capacity on this model. Your quota will reset after 19h14m47s.',
      data: null,
    })?.details as { usageLimit?: { retryAfterMs?: number | null } } | undefined;
    expect(details).toMatchObject({ source: 'usage_limit', usageLimit: { limitCategory: 'usage_limit', quotaScope: 'model' } });
    expect(details?.usageLimit?.retryAfterMs).toBe(((19 * 60 + 14) * 60 + 47) * 1000);
  });

  it('leaves generic retryable quota errors and prompt responses to the host', () => {
    const project = GEMINI_ACP_RUNTIME_DEFINITION.sessionUpdates?.projectTerminalEvidence;
    expect(project?.({
      kind: 'request_error',
      code: 429,
      message: 'Resource has been exhausted (e.g. check quota).\nSuggested retry after 60s.',
      data: null,
    })).toBeNull();
    expect(project?.({ kind: 'prompt_response', stopReason: 'end_turn', meta: null })).toBeNull();
    expect(GEMINI_ACP_RUNTIME_DEFINITION.sessionUpdates?.project({ sessionUpdate: 'agent_message_chunk' })).toBeNull();
  });
});
