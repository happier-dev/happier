import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { AgentAcpHistorySession, AgentSessionConversationRollbackRequest } from '@happier-dev/plugin-sdk/agents/runtime';
import { describe, expect, it, vi } from 'vitest';

import { GROK_ACP_HISTORY } from '../../../../../../packages/plugins/grok/src/agent/acp/historyControls';
import { createAcpRewindControl } from './createAcpRewindControl';

type RequestExtension = AgentAcpHistorySession['requestExtension'];

function createGrokConversationRollbackControl(session: AgentAcpHistorySession) {
  const rewind = GROK_ACP_HISTORY.rewind;
  if (!rewind) throw new Error('Expected the Grok rewind contribution');
  return createAcpRewindControl(rewind, session);
}

describe('ACP rewind control with the Grok contribution', () => {
  it('rewinds once to the selected prompt with conversation_only scope', async () => {
    const requestExtension = vi.fn<RequestExtension>(async (methods): Promise<JsonValue> => (
      methods[0] === 'x.ai/rewind/points'
        ? { points: [] }
        : { success: true }
    ));
    const control = createGrokConversationRollbackControl({
      getProviderSessionId: () => 'grok-session-1',
      requestExtension,
    });
    const result = await control.rollback({
      operationId: 'operation-1',
      target: { kind: 'beforeTurn', turnId: 'turn-2' },
      mode: 'conversation_only',
      affectedTurns: [{
        turnId: 'turn-2',
        providerCheckpoint: { kind: 'grok_prompt_index', promptIndex: 4 },
      }],
      providerSessionId: 'grok-session-1',
      runtimeIncarnationId: 'runtime-1',
    });

    expect(result).toEqual({
      status: 'applied',
      effects: { restoredScopes: ['conversation'] },
    });
    expect(requestExtension).toHaveBeenCalledTimes(2);
    expect(requestExtension).toHaveBeenNthCalledWith(1, [
      'x.ai/rewind/points',
    ], {
      sessionId: 'grok-session-1',
    }, expect.any(Object));
    expect(requestExtension).toHaveBeenNthCalledWith(2, [
      'x.ai/rewind/execute',
    ], {
      sessionId: 'grok-session-1',
      targetPromptIndex: 4,
      force: true,
      mode: 'conversation_only',
    }, expect.any(Object));
  });

  it('rolls back against a provider session id whose padding is part of its bytes', async () => {
    // Grok minted this id. The live session reports the same exact bytes, so
    // rollback must proceed -- rejecting it for "not already trimmed" refuses a
    // session identity the Agent itself issued.
    const opaqueProviderSessionId = '  provider\nses/AB+cd==  ';
    const requestExtension = vi.fn<RequestExtension>(async (methods): Promise<JsonValue> => (
      methods[0] === 'x.ai/rewind/points'
        ? { points: [] }
        : { success: true }
    ));
    const control = createGrokConversationRollbackControl({
      getProviderSessionId: () => opaqueProviderSessionId,
      requestExtension,
    });

    await expect(control.rollback({
      operationId: 'operation-1',
      target: { kind: 'beforeTurn', turnId: 'turn-2' },
      affectedTurns: [{
        turnId: 'turn-2',
        providerCheckpoint: { kind: 'grok_prompt_index', promptIndex: 4 },
      }],
      providerSessionId: opaqueProviderSessionId,
      runtimeIncarnationId: 'runtime-1',
    })).resolves.toEqual({ status: 'applied' });

    expect(requestExtension).toHaveBeenNthCalledWith(1, [
      'x.ai/rewind/points',
    ], {
      sessionId: opaqueProviderSessionId,
    }, expect.any(Object));
  });

  it('rejects a blank provider session id', async () => {
    const control = createGrokConversationRollbackControl({
      getProviderSessionId: () => '   \n  ',
      requestExtension: vi.fn<RequestExtension>(async () => ({ success: true })),
    });

    await expect(control.rollback({
      operationId: 'operation-1',
      target: { kind: 'beforeTurn', turnId: 'turn-2' },
      affectedTurns: [{
        turnId: 'turn-2',
        providerCheckpoint: { kind: 'grok_prompt_index', promptIndex: 4 },
      }],
      providerSessionId: '   \n  ',
      runtimeIncarnationId: 'runtime-1',
    })).resolves.toMatchObject({ status: 'rejected' });
  });

  it('uses the observed legacy rewind namespace after a non-destructive probe', async () => {
    const requestExtension = vi.fn<RequestExtension>(async (methods): Promise<JsonValue> => {
      if (methods[0] === 'x.ai/rewind/points') {
        throw { code: -32601, message: 'Method not found' };
      }
      if (methods[0] === '_x.ai/rewind/points') return { points: [] };
      return { success: true };
    });
    const control = createGrokConversationRollbackControl({
      getProviderSessionId: () => 'grok-session-1',
      requestExtension,
    });

    await expect(control.rollback({
      operationId: 'operation-1',
      target: { kind: 'beforeTurn', turnId: 'turn-2' },
      affectedTurns: [{
        turnId: 'turn-2',
        providerCheckpoint: { kind: 'grok_prompt_index', promptIndex: 4 },
      }],
      providerSessionId: 'grok-session-1',
      runtimeIncarnationId: 'runtime-1',
    })).resolves.toEqual({ status: 'applied' });

    expect(requestExtension).toHaveBeenCalledTimes(3);
    expect(requestExtension.mock.calls.map(([methods]) => methods)).toEqual([
      ['x.ai/rewind/points'],
      ['_x.ai/rewind/points'],
      ['_x.ai/rewind/execute'],
    ]);
  });

  it('does not issue a destructive rewind when neither namespace probe succeeds', async () => {
    const requestExtension = vi.fn<RequestExtension>(async () => {
      throw { code: -32601, message: 'Method not found' };
    });
    const control = createGrokConversationRollbackControl({
      getProviderSessionId: () => 'grok-session-1',
      requestExtension,
    });

    await expect(control.rollback({
      operationId: 'operation-1',
      target: { kind: 'beforeTurn', turnId: 'turn-2' },
      affectedTurns: [{
        turnId: 'turn-2',
        providerCheckpoint: { kind: 'grok_prompt_index', promptIndex: 4 },
      }],
      providerSessionId: 'grok-session-1',
      runtimeIncarnationId: 'runtime-1',
    })).resolves.toMatchObject({
      status: 'unavailable',
      retryable: false,
    });

    expect(requestExtension.mock.calls.map(([methods]) => methods)).toEqual([
      ['x.ai/rewind/points'],
      ['_x.ai/rewind/points'],
    ]);
  });

  it.each([
    {
      label: 'an untyped method-not-found code',
      error: { code: -32601, message: '"Method not found": x.ai/rewind/execute' },
    },
    {
      label: 'an untyped method-not-found Error',
      error: new Error('Method not found'),
    },
    {
      label: 'a spoofed RequestError name and method-not-found code',
      error: Object.assign(new Error('Method not found'), {
        name: 'RequestError',
        code: -32601,
      }),
    },
  ])('does not retry destructive rewind after $label', async ({ error }) => {
    const requestExtension = vi.fn<RequestExtension>(async (methods): Promise<JsonValue> => {
      if (methods[0] === 'x.ai/rewind/points') return { points: [] };
      throw error;
    });
    const control = createGrokConversationRollbackControl({
      getProviderSessionId: () => 'grok-session-1',
      requestExtension,
    });

    await expect(control.rollback({
      operationId: 'operation-1',
      target: { kind: 'beforeTurn', turnId: 'turn-2' },
      affectedTurns: [{
        turnId: 'turn-2',
        providerCheckpoint: { kind: 'grok_prompt_index', promptIndex: 4 },
      }],
      providerSessionId: 'grok-session-1',
      runtimeIncarnationId: 'runtime-1',
    })).resolves.toMatchObject({ status: 'outcomeUnknown' });

    expect(requestExtension).toHaveBeenCalledTimes(2);
    expect(requestExtension.mock.calls.filter(([methods]) => (
      methods[0].endsWith('/rewind/execute')
    ))).toHaveLength(1);
  });

  it('does not report rollback applied without an authoritative successful rewind response', async () => {
    const request: AgentSessionConversationRollbackRequest = {
      operationId: 'operation-1',
      target: { kind: 'beforeTurn' as const, turnId: 'turn-2' },
      affectedTurns: [{
        turnId: 'turn-2',
        providerCheckpoint: { kind: 'grok_prompt_index', promptIndex: 4 },
      }],
      providerSessionId: 'grok-session-1',
      runtimeIncarnationId: 'runtime-1',
    };
    const responseAfterProbe = (response: JsonValue) => vi.fn<RequestExtension>(async (methods): Promise<JsonValue> => (
      methods[0] === 'x.ai/rewind/points'
        ? { points: [] }
        : response
    ));
    const rejected = createGrokConversationRollbackControl({
      getProviderSessionId: () => 'grok-session-1',
      requestExtension: responseAfterProbe({
        success: false,
        error: 'Cannot rewind to this prompt',
      }),
    });
    const ambiguous = createGrokConversationRollbackControl({
      getProviderSessionId: () => 'grok-session-1',
      requestExtension: responseAfterProbe({}),
    });

    await expect(rejected.rollback(request)).resolves.toMatchObject({
      status: 'rejected',
      retryable: false,
    });
    await expect(ambiguous.rollback(request)).resolves.toMatchObject({
      status: 'outcomeUnknown',
    });
  });

  it('fails closed before a destructive request when the target coordinate is absent or ambiguous', async () => {
    const requestExtension = vi.fn<RequestExtension>();
    const control = createGrokConversationRollbackControl({
      getProviderSessionId: () => 'grok-session-1',
      requestExtension,
    });
    const base = {
      operationId: 'operation-1',
      target: { kind: 'beforeTurn' as const, turnId: 'turn-2' },
      providerSessionId: 'grok-session-1',
      runtimeIncarnationId: 'runtime-1',
    };

    await expect(control.rollback({
      ...base,
      affectedTurns: [{ turnId: 'turn-2' }],
    })).resolves.toMatchObject({ status: 'rejected' });
    await expect(control.rollback({
      ...base,
      affectedTurns: [
        { turnId: 'turn-2', providerCheckpoint: { kind: 'grok_prompt_index', promptIndex: 4 } },
        { turnId: 'turn-3', providerCheckpoint: { kind: 'grok_prompt_index', promptIndex: 4 } },
      ],
    })).resolves.toMatchObject({ status: 'rejected' });
    expect(requestExtension).not.toHaveBeenCalled();
  });

  it('reports an ambiguous destructive transport outcome without retrying', async () => {
    const requestExtension = vi.fn<RequestExtension>(async (methods): Promise<JsonValue> => {
      if (methods[0] === 'x.ai/rewind/points') return { points: [] };
      throw new Error('connection lost after send');
    });
    const control = createGrokConversationRollbackControl({
      getProviderSessionId: () => 'grok-session-1',
      requestExtension,
    });
    const result = await control.rollback({
      operationId: 'operation-1',
      target: { kind: 'beforeTurn', turnId: 'turn-2' },
      affectedTurns: [{
        turnId: 'turn-2',
        providerCheckpoint: { kind: 'grok_prompt_index', promptIndex: 4 },
      }],
      providerSessionId: 'grok-session-1',
      runtimeIncarnationId: 'runtime-1',
    });

    expect(result).toMatchObject({ status: 'outcomeUnknown' });
    expect(requestExtension).toHaveBeenCalledTimes(2);
    expect(requestExtension.mock.calls.filter(([methods]) => (
      methods[0].endsWith('/rewind/execute')
    ))).toHaveLength(1);
  });

  it('rechecks the provider session after probing and before destructive execution', async () => {
    let providerSessionId = 'grok-session-1';
    const requestExtension = vi.fn<RequestExtension>(async () => {
      providerSessionId = 'grok-session-2';
      return { points: [] };
    });
    const control = createGrokConversationRollbackControl({
      getProviderSessionId: () => providerSessionId,
      requestExtension,
    });

    await expect(control.rollback({
      operationId: 'operation-1',
      target: { kind: 'beforeTurn', turnId: 'turn-2' },
      affectedTurns: [{
        turnId: 'turn-2',
        providerCheckpoint: { kind: 'grok_prompt_index', promptIndex: 4 },
      }],
      providerSessionId: 'grok-session-1',
      runtimeIncarnationId: 'runtime-1',
    })).resolves.toMatchObject({
      status: 'rejected',
      retryable: false,
    });

    expect(requestExtension.mock.calls.map(([methods]) => methods)).toEqual([
      ['x.ai/rewind/points'],
    ]);
  });

  it('rechecks cancellation after probing and before destructive execution', async () => {
    const controller = new AbortController();
    const requestExtension = vi.fn<RequestExtension>(async () => {
      controller.abort();
      return { points: [] };
    });
    const control = createGrokConversationRollbackControl({
      getProviderSessionId: () => 'grok-session-1',
      requestExtension,
    });

    await expect(control.rollback({
      operationId: 'operation-1',
      target: { kind: 'beforeTurn', turnId: 'turn-2' },
      affectedTurns: [{
        turnId: 'turn-2',
        providerCheckpoint: { kind: 'grok_prompt_index', promptIndex: 4 },
      }],
      providerSessionId: 'grok-session-1',
      runtimeIncarnationId: 'runtime-1',
    }, { signal: controller.signal })).resolves.toMatchObject({
      status: 'unavailable',
      retryable: false,
    });

    expect(requestExtension.mock.calls.map(([methods]) => methods)).toEqual([
      ['x.ai/rewind/points'],
    ]);
  });
});
