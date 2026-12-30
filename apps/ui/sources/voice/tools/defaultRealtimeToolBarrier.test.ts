import { describe, expect, it, vi } from 'vitest';

import { t } from '@/text';

import { createRealtimeToolBarrierForVoiceHandlers } from './defaultRealtimeToolBarrier';
import { resolveVoiceToolEffectClass } from './handlers';

function call(overrides: Record<string, unknown> = {}) {
  return {
    v: 1 as const,
    responseId: 'response-1',
    callId: 'call-1',
    toolName: 'listMachines',
    order: 0,
    arguments: { limit: 50 },
    ...overrides,
  };
}

describe('default realtime tool barrier integration', () => {
  it.each([
    { transport: 'direct', encoded: false }, { transport: 'direct', encoded: true },
    { transport: 'generic', encoded: false }, { transport: 'generic', encoded: true },
  ] as const)('dispatches the published decoder input ($transport, encoded: $encoded)', async ({ transport, encoded }) => {
    let dispatched: unknown;
    const toolName = transport === 'direct' ? 'listSessions' : 'action_execute';
    const barrier = createRealtimeToolBarrierForVoiceHandlers({
      handlers: { [toolName]: async input => {
        dispatched = input;
        return JSON.stringify(transport === 'direct' ? { ok: true, sessions: [] }
          : { ok: true, result: { sessions: [] } });
      } },
      readRedactionPrefs: () => ({ shareFilePaths: false, shareSessionSummary: false, sharePermissionRequests: false }),
      submitResults: async () => {}, continueResponse: async () => {},
    });
    try {
      const input = encoded ? JSON.stringify({ limit: '10' }) : { limit: '10' };
      const result = await barrier.run({ responseId: 'response-1', calls: [call({ toolName,
        arguments: transport === 'direct' ? input : { actionId: 'session.list', input },
      })] });
      expect(result.results[0]?.status).toBe('success');
      expect(dispatched).toEqual(transport === 'direct' ? { limit: 10 }
        : { actionId: 'session.list', input: { limit: 10 } });
    } finally { barrier.dispose(); }
  });

  it.each([
    { transport: 'direct', shareFilePaths: true },
    { transport: 'generic', shareFilePaths: true },
    { transport: 'generic_envelope', shareFilePaths: true },
    { transport: 'direct', shareFilePaths: false },
  ] as const)(
    'retains content-free validation issues before any handler effect ($transport, paths: $shareFilePaths)', async ({ transport, shareFilePaths }) => {
      const handler = vi.fn(async () => JSON.stringify({ ok: true }));
      const submitted: unknown[] = [];
      const toolName = transport === 'direct' ? 'memorySearch' : 'action_execute';
      const input = { query: { query: 'PRIVATE_INPUT_CANARY', maxResults: null }, UNKNOWN_KEY_CANARY: 'PRIVATE_INPUT_CANARY' };
      const barrier = createRealtimeToolBarrierForVoiceHandlers({
        handlers: { [toolName]: handler },
        readRedactionPrefs: () => ({ shareFilePaths, shareSessionSummary: false,
          sharePermissionRequests: false, shareRecentMessages: true }),
        submitResults: async (_id, results) => { submitted.push(results); }, continueResponse: async () => {},
      });
      try {
        const result = await barrier.run({ responseId: 'response-1', calls: [call({ toolName,
          arguments: transport === 'direct' ? input : { actionId: 'memory.search', input,
            ...(transport === 'generic_envelope' ? { UNKNOWN_ENVELOPE_KEY_CANARY: 'PRIVATE_INPUT_CANARY' } : {}) },
        })] });
        expect(result.results[0]).toMatchObject({ status: 'error', errorCode: 'invalid_tool_call',
          errorDetails: { issues: expect.arrayContaining([expect.objectContaining(transport === 'generic_envelope'
            // The model wrote this name itself, so it may read it back. What stands in the field stays out.
            ? { code: 'unrecognized_keys', path: [], message: 'Unrecognized input fields: UNKNOWN_ENVELOPE_KEY_CANARY' }
            : { code: 'invalid_type', path: ['query', 'maxResults'], expected: 'number' })]) } });
        expect(submitted).toEqual([result.results]);
        expect(handler).not.toHaveBeenCalled();
        for (const canary of ['PRIVATE_INPUT_CANARY', 'UNKNOWN_KEY_CANARY']) {
          expect(JSON.stringify(result)).not.toContain(canary);
          expect(JSON.stringify(submitted)).not.toContain(canary);
        }
      } finally { barrier.dispose(); }
    },
  );

  it.each([
    { told: 'waits for its list', status: 'waiting', replies: 0 },
    { told: 'was sent', status: 'sent', replies: 0 },
    { told: 'was sent, asked for by name', status: 'sent', byName: true, replies: 0 },
    { told: 'was refused', status: 'refused', replies: 1 },
    { told: 'waits beside another answer', status: 'waiting', beside: true, replies: 1 },
  ])('leaves the answer to the Brief itself: it $told', async ({ status, byName, beside, replies }) => {
    const continueResponse = vi.fn(async () => {});
    const submitted: unknown[] = [];
    const brief = { status, attemptId: '1' };
    const barrier = createRealtimeToolBarrierForVoiceHandlers({
      handlers: { requestVoiceBrief: async () => JSON.stringify({ ok: true, ...brief }),
        action_execute: async () => JSON.stringify({ ok: true, result: brief }),
        listMachines: async () => JSON.stringify({ ok: true, machines: [] }) },
      readRedactionPrefs: () => ({ shareFilePaths: false, shareSessionSummary: false, sharePermissionRequests: false }),
      submitResults: async (_id, results) => { submitted.push(...results); }, continueResponse,
    });
    try {
      await barrier.run({ responseId: 'response-1', calls: [
        byName ? call({ toolName: 'action_execute', arguments: { actionId: 'ui.voice_global.brief.request', input: {} } })
          : call({ toolName: 'requestVoiceBrief', arguments: {} }),
        ...(beside ? [call({ callId: 'call-2', order: 1 })] : []),
      ] });
      expect(submitted).toHaveLength(beside ? 2 : 1);
      expect(submitted[0]).toMatchObject({ status: 'success' });
      expect(continueResponse).toHaveBeenCalledTimes(replies);
    } finally { barrier.dispose(); }
  });

  const fact = { localId: 'message-1', code: 'session_input_target_unavailable' };
  it.each([
    { told: 'a message that waits', result: { ok: true, status: 'held', ...fact }, says: 'Message queued', continuesAfterReadout: true },
    { told: 'a message that waits, sent by name', toolName: 'action_execute', result: { ok: true, result: { status: 'held', ...fact } }, says: 'Message queued', continuesAfterReadout: true },
    { told: 'a message that waits after a yes', toolName: 'action_execute', actionId: 'approval.request.decide',
      result: { ok: true, result: { status: 'executed', artifactId: 'request-1', execution: { ok: true, result: { status: 'held', ...fact } } } },
      says: 'Message queued', continuesAfterReadout: true },
    { told: 'a discard that kept a newer file, after a yes', toolName: 'action_execute', actionId: 'approval.request.decide',
      result: { ok: true, result: { status: 'executed', artifactId: 'request-1', execution: { ok: true, result: { success: true, entries: [],
        outcome: { v: 1, kind: 'succeeded', nextActions: [], message: '1 file changed after it was listed and was kept.' } } } } },
      says: 'Done. 1 file changed after it was listed and was kept.', continuesAfterReadout: true },
    { told: 'a discard with nothing more to say', toolName: 'action_execute', actionId: 'approval.request.decide',
      result: { ok: true, result: { status: 'executed', artifactId: 'request-1', execution: { ok: true, result: { success: true, entries: [],
        outcome: { v: 1, kind: 'succeeded', nextActions: [] } } } } }, says: undefined },
    { told: 'a queued message without sharing the title', result: { ok: true, status: 'accepted', localId: 'message-1' },
      says: t('voiceSurface.sessionSendQueued', {}), continuesAfterReadout: true },
    { told: 'a call the model can correct', result: { ok: false, errorCode: 'invalid_parameters' }, says: undefined },
  ])('reports the Action outcome and settles its readout: $told', async ({ toolName = 'sendSessionMessage', actionId = 'session.message.send', result, says, continuesAfterReadout }) => {
    const readouts: unknown[] = [];
    const barrier = createRealtimeToolBarrierForVoiceHandlers({
      handlers: { [toolName]: async () => JSON.stringify(result) },
      readRedactionPrefs: () => ({ shareFilePaths: false, shareSessionSummary: false, sharePermissionRequests: false }),
      submitResults: async () => {},
      continueResponse: async (_id, _signal, _origin, _turn, hostText, continueAfterReadout) => {
        readouts.push({ hostText, continueAfterReadout });
      },
    });
    const input = actionId === 'session.message.send' ? { sessionTitle: 'Check the van', message: 'Check the van' } : { artifactId: 'request-1', decision: 'approve' };
    try {
      await barrier.run({ responseId: 'response-1', calls: [call({ toolName, arguments: toolName === 'action_execute' ? { actionId, input } : input })] });
      expect(readouts).toEqual([{ hostText: says, continueAfterReadout: continuesAfterReadout }]);
    } finally { barrier.dispose(); }
  });

  it.each([false, true])('continues to a lookup beside an unconfirmed send (lookup first: %s)', async lookupFirst => {
    const continueResponse = vi.fn(async () => {});
    const submitResults = vi.fn(async () => {});
    const barrier = createRealtimeToolBarrierForVoiceHandlers({
      handlers: {
        sendSessionMessage: async () => JSON.stringify({ ok: true, status: 'outcomeUnknown', localId: 'message-1', code: 'outcome_unknown', title: 'Canal' }),
        listSessions: async () => JSON.stringify({ ok: true, sessions: [{ id: 'canal', title: 'Canal' }] }),
      },
      readRedactionPrefs: () => ({ shareFilePaths: false, shareSessionSummary: true, sharePermissionRequests: false }),
      submitResults, continueResponse,
    });
    try {
      await barrier.run({ responseId: 'response-1', calls: [
        call({ callId: 'send', order: lookupFirst ? 1 : 0, toolName: 'sendSessionMessage',
          arguments: { sessionTitle: 'Canal', message: 'Run checks', reply: 'none' } }),
        call({ callId: 'lookup', order: lookupFirst ? 0 : 1, toolName: 'listSessions', arguments: {} }),
      ] });
      expect(submitResults).toHaveBeenCalledWith('response-1', expect.arrayContaining([
        expect.objectContaining({ callId: 'lookup', status: 'success' }),
      ]), expect.any(AbortSignal));
      expect(continueResponse).toHaveBeenCalledWith('response-1', expect.any(AbortSignal),
        expect.anything(), undefined, expect.stringContaining(t('session.askRecord.unsure')), true, false);
    } finally { barrier.dispose(); }
  });

  it.each([
    { status: 'accepted', finalText: t('voiceSurface.sessionSendQueued', { title: 'Canal' }), continues: true },
    { status: 'rejected', finalText: t('session.askRecord.notSent'), continues: undefined },
  ])('reads an accepted send and then a $status send in call order', async ({ status, finalText, continues }) => {
    const continueResponse = vi.fn(async () => {});
    const barrier = createRealtimeToolBarrierForVoiceHandlers({
      handlers: { sendSessionMessage: async input => {
        const { sessionTitle } = input as { sessionTitle: string };
        return JSON.stringify(sessionTitle === 'Canal' && status === 'rejected'
          ? { ok: true, status, code: 'session_input_target_unavailable' }
          : { ok: true, status: 'accepted', localId: sessionTitle, title: sessionTitle });
      } },
      readRedactionPrefs: () => ({ shareFilePaths: false, shareSessionSummary: true, sharePermissionRequests: false }),
      submitResults: async () => {}, continueResponse,
    });
    try {
      await barrier.run({ responseId: 'response-1', calls: [
        call({ callId: 'second', order: 1, toolName: 'sendSessionMessage', arguments: { sessionTitle: 'Canal', message: 'Test' } }),
        call({ callId: 'first', toolName: 'sendSessionMessage', arguments: { sessionTitle: 'Ridge', message: 'Test' } }),
      ] });
      const ridgeQueued = t('voiceSurface.sessionSendQueued', { title: 'Ridge' });
      expect(continueResponse).toHaveBeenCalledExactlyOnceWith(
        'response-1', expect.any(AbortSignal), expect.anything(), undefined, `${ridgeQueued}\n${finalText}`, continues, false,
      );
    } finally { barrier.dispose(); }
  });

  it('refuses generic execution on an attached Agent current-UI-only surface', async () => {
    const handler = vi.fn(async () => JSON.stringify({ ok: true, result: {} }));
    const barrier = createRealtimeToolBarrierForVoiceHandlers({
      handlers: { action_execute: handler }, exposure: 'current_ui_only',
      readRedactionPrefs: () => ({ shareFilePaths: true, shareSessionSummary: true, sharePermissionRequests: true }),
      submitResults: async () => {}, continueResponse: async () => {},
    });
    const result = await barrier.run({ responseId: 'response-1', calls: [call({ toolName: 'action_execute',
      arguments: { actionId: 'ui.voice_global.reset', input: {} } })] });
    expect(result.results[0]).toMatchObject({ status: 'error', errorCode: 'invalid_tool_call' });
    expect(handler).not.toHaveBeenCalled();
    barrier.dispose();
  });

  it('keeps an unpublished generic Action opaque and does not dispatch it', async () => {
    const handler = vi.fn(async () => JSON.stringify({ ok: true }));
    const barrier = createRealtimeToolBarrierForVoiceHandlers({
      handlers: { action_execute: handler },
      readRedactionPrefs: () => ({ shareFilePaths: true, shareSessionSummary: true, sharePermissionRequests: true }),
      submitResults: async () => {}, continueResponse: async () => {},
    });
    try {
      const result = await barrier.run({ responseId: 'response-1', calls: [call({ toolName: 'action_execute',
        arguments: { actionId: 'UNPUBLISHED_ACTION_CANARY', input: { value: 'PRIVATE_INPUT_CANARY' } },
      })] });
      expect(result.results[0]).toMatchObject({ status: 'error', errorCode: 'invalid_tool_call' });
      // The model learns which operand was wrong, never the value it sent.
      expect(result.results[0]?.errorDetails).toEqual({ issues: [{ code: 'unknown_action', path: ['actionId'] }] });
      expect(handler).not.toHaveBeenCalled();
      expect(JSON.stringify(result)).not.toContain('UNPUBLISHED_ACTION_CANARY');
      expect(JSON.stringify(result)).not.toContain('PRIVATE_INPUT_CANARY');
    } finally { barrier.dispose(); }
  });
  it('classifies provider tools from the canonical ActionSpec side-effect owner', () => {
    expect(resolveVoiceToolEffectClass('listMachines')).toBe('read_only');
    expect(resolveVoiceToolEffectClass('sendSessionMessage')).toBe('external');
    expect(resolveVoiceToolEffectClass('unknownVoiceTool')).toBe('external');
  });

  it('applies target Action privacy to generic reads after handler completion', async () => {
    const barrier = createRealtimeToolBarrierForVoiceHandlers({
      handlers: { action_execute: async () => JSON.stringify({ ok: true, items: [{ machineId: 'private-machine' }] }) },
      readRedactionPrefs: () => ({ shareFilePaths: false, shareSessionSummary: false,
        sharePermissionRequests: false, shareDeviceInventory: false, shareRecentMessages: false }),
      submitResults: async () => undefined,
      continueResponse: async () => undefined,
    });
    const result = await barrier.run({ responseId: 'response-1', calls: [call({ toolName: 'action_execute',
      arguments: { actionId: 'machines.list', input: {} } })] });
    expect(result.results).toEqual([expect.objectContaining({ status: 'success',
      output: { ok: false, errorCode: 'privacy_disabled', error: expect.any(String) } })]);
    expect(JSON.stringify(result)).not.toContain('private-machine');
  });

  it('uses canonical handlers and redacts their parsed result before the provider boundary', async () => {
    const submitResults = vi.fn(async () => undefined);
    const handler = vi.fn(async () => JSON.stringify({
      ok: true,
      title: 'private session summary',
      locationLabel: '/Users/alice/private-repo',
      machineId: 'machine-1',
    }));
    const barrier = createRealtimeToolBarrierForVoiceHandlers({
      handlers: { listMachines: handler },
      readRedactionPrefs: () => ({
        shareFilePaths: false,
        shareSessionSummary: false,
        sharePermissionRequests: false,
        shareDeviceInventory: true,
        shareRecentMessages: true,
      }),
      submitResults,
      continueResponse: async () => undefined,
    });

    const result = await barrier.run({ responseId: 'response-1', calls: [call()] });
    expect(handler).toHaveBeenCalledWith(
      { limit: 50 },
      expect.objectContaining({ callId: 'call-1', signal: expect.any(AbortSignal) }),
    );
    expect(result.results).toEqual([
      expect.objectContaining({
        status: 'success',
        output: { ok: true, machineId: 'machine-1' },
      }),
    ]);
    expect(JSON.stringify(submitResults.mock.calls)).not.toContain('private session summary');
    expect(JSON.stringify(submitResults.mock.calls)).not.toContain('/Users/alice');
  });

  it('passes the realtime call identity and cancellation signal only through the invocation context', async () => {
    const handler = vi.fn(async () => JSON.stringify({ ok: true }));
    const barrier = createRealtimeToolBarrierForVoiceHandlers({
      handlers: { listMachines: handler },
      readRedactionPrefs: () => ({
        shareFilePaths: true,
        shareSessionSummary: true,
        sharePermissionRequests: true,
        shareDeviceInventory: true,
        shareRecentMessages: true,
      }),
      submitResults: async () => undefined,
      continueResponse: async () => undefined,
    });

    await barrier.run({ responseId: 'response-1', calls: [call()] });

    expect(handler).toHaveBeenCalledWith(
      { limit: 50 },
      expect.objectContaining({
        callId: 'call-1',
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it('turns canonical handler failures into safe typed results without leaking messages', async () => {
    const barrier = createRealtimeToolBarrierForVoiceHandlers({
      handlers: {
        listMachines: async () => JSON.stringify({
          ok: false,
          errorCode: 'machine_unavailable',
          errorMessage: '/Users/alice/private raw provider detail',
        }),
      },
      readRedactionPrefs: () => ({
        shareFilePaths: false,
        shareSessionSummary: false,
        sharePermissionRequests: false,
        shareDeviceInventory: true,
        shareRecentMessages: true,
      }),
      submitResults: async () => undefined,
      continueResponse: async () => undefined,
    });

    const result = await barrier.run({ responseId: 'response-1', calls: [call()] });
    expect(result.results).toEqual([
      expect.objectContaining({ status: 'error', errorCode: 'machine_unavailable' }),
    ]);
    expect(JSON.stringify(result)).not.toContain('/Users/alice');
    expect(JSON.stringify(result)).not.toContain('raw provider detail');
  });

  it('rechecks inventory privacy after handler completion before submitting the result', async () => {
    const submitResults = vi.fn(async () => undefined);
    const barrier = createRealtimeToolBarrierForVoiceHandlers({
      handlers: {
        listMachines: async () => JSON.stringify({
          ok: true,
          items: [{ machineId: 'machine_secret', label: 'Private workstation' }],
        }),
      },
      readRedactionPrefs: () => ({
        shareFilePaths: true,
        shareSessionSummary: true,
        sharePermissionRequests: true,
        shareDeviceInventory: false,
        shareRecentMessages: true,
      }),
      submitResults,
      continueResponse: async () => undefined,
    });

    const result = await barrier.run({ responseId: 'response-1', calls: [call()] });

    expect(JSON.stringify(result)).not.toContain('machine_secret');
    expect(JSON.stringify(result)).not.toContain('Private workstation');
    expect(result.results).toEqual([
      expect.objectContaining({
        status: 'success',
        output: {
          ok: false,
          errorCode: 'privacy_disabled',
          errorMessage: expect.any(String),
        },
      }),
    ]);
    expect(JSON.stringify(submitResults.mock.calls)).not.toContain('machine_secret');
  });
});
