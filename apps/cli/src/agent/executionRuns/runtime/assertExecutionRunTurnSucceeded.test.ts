import { describe, expect, it, vi } from 'vitest';

import { assertExecutionRunTurnSucceeded } from './assertExecutionRunTurnSucceeded';

describe('assertExecutionRunTurnSucceeded', () => {
  it('rethrows the underlying error for failed outcomes', async () => {
    const boom = new Error('provider crashed');
    await expect(
      assertExecutionRunTurnSucceeded({
        backend: {},
        outcome: { kind: 'failed', error: boom },
        text: '',
      }),
    ).rejects.toBe(boom);
  });

  it('throws a typed provider_inactivity_timeout error for timed_out outcomes', async () => {
    await expect(
      assertExecutionRunTurnSucceeded({
        backend: {},
        outcome: { kind: 'timed_out', capMs: 15_000 },
        text: '',
      }),
    ).rejects.toMatchObject({
      executionRunErrorCode: 'provider_inactivity_timeout',
    });
  });

  it('throws an AbortError for aborted outcomes', async () => {
    await expect(
      assertExecutionRunTurnSucceeded({
        backend: {},
        outcome: { kind: 'aborted', stopReason: 'cancelled' },
        text: '',
      }),
    ).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  it('prefers classifyAssistantTurnFailure over generic refusal error and forwards stopReason and session id', async () => {
    const classified = Object.assign(new Error('quota exhausted'), { code: 'usage_limit' });
    const classifyAssistantTurnFailure = vi.fn(async () => classified);

    await expect(
      assertExecutionRunTurnSucceeded({
        backend: { classifyAssistantTurnFailure },
        outcome: { kind: 'refused', stopReason: 'refusal' },
        text: '⚠ quota exhausted',
        lastMessageText: '⚠ quota exhausted',
        turnText: '⚠ quota exhausted',
        providerSessionId: 'prov-1',
      }),
    ).rejects.toBe(classified);

    expect(classifyAssistantTurnFailure).toHaveBeenCalledWith({
      text: '⚠ quota exhausted',
      lastMessageText: '⚠ quota exhausted',
      turnText: '⚠ quota exhausted',
      stopReason: 'refusal',
      providerSessionId: 'prov-1',
    });
  });

  it('throws a refusal error when outcome is refused and classifier returns null', async () => {
    await expect(
      assertExecutionRunTurnSucceeded({
        backend: { classifyAssistantTurnFailure: async () => null },
        outcome: { kind: 'refused', stopReason: 'refusal' },
        text: 'refused',
      }),
    ).rejects.toThrow(/refused/i);
  });

  it('throws classified failure even when outcome is completed or undefined', async () => {
    const classified = new Error('assistant warning failure');
    await expect(
      assertExecutionRunTurnSucceeded({
        backend: { classifyAssistantTurnFailure: async () => classified },
        outcome: { kind: 'completed', stopReason: 'end_turn' },
        text: '\n⚠ Error\n',
      }),
    ).rejects.toBe(classified);

    await expect(
      assertExecutionRunTurnSucceeded({
        backend: { classifyAssistantTurnFailure: async () => classified },
        outcome: undefined,
        text: '\n⚠ Error\n',
      }),
    ).rejects.toBe(classified);
  });

  it('resolves cleanly when outcome is completed or undefined and no failure is classified', async () => {
    await expect(
      assertExecutionRunTurnSucceeded({
        backend: { classifyAssistantTurnFailure: async () => null },
        outcome: { kind: 'completed', stopReason: 'end_turn' },
        text: 'OK',
      }),
    ).resolves.toBeUndefined();

    await expect(
      assertExecutionRunTurnSucceeded({
        backend: {},
        outcome: undefined,
        text: 'OK',
      }),
    ).resolves.toBeUndefined();
  });
});
