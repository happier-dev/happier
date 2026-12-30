import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

import { CLAUDE_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';

import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import * as daemonControl from '@/daemon/controlClient';
import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';

import { withClaudeEngine } from './claude';
import { openSession, startRun, withRuntimeObserver } from './host';

const emptyModelResult = {
  type: 'result', uuid: '$id', session_id: '$conversation', subtype: 'success', is_error: false,
  api_error_status: null, stop_reason: 'end_turn', terminal_reason: 'completed', result: '',
};

it.each([
  { name: 'delivers the input already waiting in Pending', connected: false },
  { name: 'does not switch a connected account or retry the failed prompt', connected: true },
])('Claude Session after an empty model result $name', ({ connected }) => withClaudeEngine(async engine => {
  const serviceId = buildQualifiedPluginContributionKey(CLAUDE_CONNECTED_ACCOUNT_SERVICE);
  const selection = { kind: 'group', serviceId, groupId: 'claude-pool',
    activeProfileId: 'primary', fallbackProfileId: 'backup', generation: 1 };
  const environment = connected ? {
    [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([selection]),
  } : {};
  // Keep the real Session failure classifier and observe its daemon transport.
  const reportFailure = vi.spyOn(daemonControl, 'notifyDaemonConnectedServiceRuntimeAuthFailure')
    .mockResolvedValue(null);
  const spawn = vi.spyOn((engine.services.exec as ExecService).clients, 'spawn');
  try {
    await runInHostedSessionScope({ environment }, async () => {
      const home = await createProtectedFirstInputHomeHarness();
      try {
        const fixture = await home.createSession('First message', {
          enqueueViaAccountHttp: true,
          metadata: {
            path: engine.cwd,
            ...(connected ? { connectedServices: { v: 2, bindingsByServiceId: {
              [serviceId]: { source: 'connected', selection: 'group', groupId: selection.groupId, profileId: selection.activeProfileId },
            } } } : {}),
          },
        });
        try {
          const conversation = await openSession({ ...engine, env: environment }, null, undefined, undefined, fixture);
          try {
            const { vendor } = engine;
            const prompts = () => vendor.prompts.map(({ text, conversation }) => ({ text, conversation }));
            await vi.waitFor(() => expect(prompts()).toEqual([{ text: 'First message', conversation: expect.any(String) }]), { timeout: 5_000 });
            const nativeConversation = vendor.prompts[0]!.conversation;
            const startingTurn = await vi.waitFor(async () => {
              const turn = (await fixture.client.readSessionTurnsProjection())?.turns[0];
              expect(turn?.status).toBe('in_progress');
              return turn!.turnId;
            }, { timeout: 5_000 });
            const queued = await fixture.enqueueOwnerInput('Already in Pending');
            expect((await fixture.readPending()).find(row => row.localId === queued)).toMatchObject({ status: 'queued' });
            expect(prompts()).toEqual([{ text: 'First message', conversation: nativeConversation }]);

            await vendor.replay!([emptyModelResult]);
            const expectedPrompts = [
              { text: 'First message', conversation: nativeConversation },
              { text: 'Already in Pending', conversation: nativeConversation },
            ];
            await vi.waitFor(() => expect(prompts()).toEqual(expectedPrompts), { timeout: 5_000 });
            await vendor.say('Answer to the queued message');
            await vendor.finishTurn();
            const settled = await vi.waitFor(async () => {
              const stored = await fixture.readTranscript();
              expect(stored.filter(row => row.localId === queued)).toMatchObject([{ deliveryResolution: { kind: 'provider_accepted' } }]);
              expect(stored.some(row => JSON.stringify(row.content).includes('Answer to the queued message'))).toBe(true);
              const turns = (await fixture.client.readSessionTurnsProjection())?.turns ?? [];
              expect(turns.find(turn => turn.turnId !== startingTurn)?.status).toBe('completed');
              return turns.find(turn => turn.turnId === startingTurn);
            }, { timeout: 5_000 });

            if (connected) {
              // The generic lookup can ask the daemon for a recorded refusal. The empty
              // result must never request a switch or report a classified auth or limit failure.
              expect(reportFailure.mock.calls.filter(([report]) =>
                report.requestedSwitch || report.classification != null)).toEqual([]);
              expect(settled?.usageWaits ?? []).toEqual([]);
              expect(spawn).toHaveBeenCalledTimes(1);
              expect(prompts()).toEqual(expectedPrompts);
            }
            expect(settled).toMatchObject({
              status: 'failed',
              lastRuntimeIssue: {
                source: 'agent_session_error',
                failureCause: { phase: 'turn', failureReason: 'unclassified_provider_error', providerErrorCode: 'claude_empty_provider_response' },
              },
            });
            expect(settled?.lastRuntimeIssue).not.toHaveProperty('usageLimit');
          } finally { await conversation.dispose(); }
        } finally { await fixture.close(); }
      } finally { await home.close(); }
    });
  } finally {
    spawn.mockRestore();
    reportFailure.mockRestore();
  }
}), 30_000);

describe.each([['Session', openSession], ['background Run', startRun]] as const)('Claude Code completion in a %s', (surface, start) => {
  // SDK 0.3.337 SDKModelRefusalFallbackMessage, as replayed in the evening audit.
  it('continues after the refusal fallback without treating the notice as an answer', () => withClaudeEngine(async engine => {
    const conversation = await start(engine, 'First message');
    const withdrawnId = randomUUID();
    const notice = 'Opus could not answer this request. Switched to Sonnet 5.5.';
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      await engine.vendor.say('Earlier retained answer.');
      await engine.vendor.replay!([
        {
          type: 'assistant', uuid: withdrawnId, session_id: '$conversation', parent_tool_use_id: null,
          message: { id: '$id', type: 'message', role: 'assistant', model: 'claude-opus-5-5',
            content: [{ type: 'text', text: 'Withdrawn half answer' }] },
        },
      ]);
      if (surface === 'Session') await vi.waitFor(() =>
        expect(JSON.stringify(conversation.readAppTranscriptSources().rows)).toContain('Withdrawn half answer'),
      );
      await engine.vendor.replay!([
        {
          type: 'system', subtype: 'model_refusal_fallback', uuid: '$id', session_id: '$conversation',
          trigger: 'refusal', direction: 'retry', scope: 'session', original_model: 'claude-opus-5-5',
          fallback_model: 'claude-sonnet-5-5', request_id: withdrawnId,
          retracted_message_uuids: [withdrawnId], content: notice,
        },
      ]);
      await engine.vendor.say('Answer of Sonnet');
      await engine.vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
      await vi.waitFor(() => {
        expect(conversation.shown()).toContain('Answer of Sonnet');
        if (surface === 'Session') {
          expect(conversation.shown()).toContain(notice);
          const rows = JSON.stringify(conversation.readAppTranscriptSources().rows);
          expect(rows).toContain('Earlier retained answer.');
          expect(rows).toContain('Answer of Sonnet');
          expect(rows).not.toContain('Withdrawn half answer');
        }
      });
      if ('readRun' in conversation) {
        const result = conversation.readRun()?.inputTurns?.last?.result;
        expect(result).toEqual({ kind: 'text', value: 'Earlier retained answer.\n\nAnswer of Sonnet' });
      }
    } finally { await conversation.dispose(); }
  }));

  // Claude Code 2.1.358 stream-json with a local Anthropic API stand-in. The CLI
  // writes a synthetic error row followed by a result with subtype "success".
  it('shows the reason for a model refusal and submits only once', () => withClaudeEngine(async engine => {
    const conversation = await start(engine, 'First message');
    const message = "API Error: Sonnet 4.5 can't help with this. Start a new session to continue.";
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      await engine.vendor.replay!([
        {
          type: 'assistant', error: 'invalid_request', uuid: '$id', session_id: '$conversation', parent_tool_use_id: null,
          message: { id: '$id', type: 'message', role: 'assistant', model: '<synthetic>', stop_reason: 'refusal',
            content: [{ type: 'text', text: message }] },
        },
        {
          type: 'result', uuid: '$id', session_id: '$conversation', subtype: 'success', is_error: true,
          api_error_status: null, stop_reason: 'refusal', terminal_reason: 'api_error', result: message,
        },
      ]);
      expect(await conversation.outcome()).toMatchObject({ status: 'failed' });
      await vi.waitFor(() => expect(conversation.shown()).toContain(message), { timeout: 15_000 });
      expect(engine.vendor.prompts).toHaveLength(1);
    } finally { await conversation.dispose(); }
  }));

  it('explains the empty failure and takes the next input', () => withClaudeEngine(async engine => {
    const conversation = await start(engine, 'First message');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      await engine.vendor.replay!([emptyModelResult]);
      expect(await conversation.outcome()).toMatchObject({
        status: 'failed', reason: expect.stringContaining('Claude finished without returning an answer.'),
      });
      if ('readRun' in conversation) {
        expect(conversation.readRun()?.inputTurns?.last).toMatchObject({ state: 'failed' });
      }
      await conversation.send('Try again.');
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2), { timeout: 15_000 });
      await engine.vendor.say('The next answer.');
      await engine.vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    } finally { await conversation.dispose(); }
  }));

  it('fails a prompt refused by a hook and takes the next input', () => withClaudeEngine(async engine => {
    const conversation = await start(engine, 'First message');
    const reason = 'Blocked by policy.';
    const notice = `UserPromptSubmit operation blocked by hook:\n${reason}`;
    const result = `${notice}\n\nOriginal prompt: First message`;
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      await engine.vendor.replay!([
        {
          type: 'system', subtype: 'informational', level: 'warning', content: notice,
          prevent_continuation: true, prompt_submit_outcome: { kind: 'blocked_by_hook', prompt_kept: false, reason },
          prompt_hook_notice: {
            kind: 'blocked', event: 'UserPromptSubmit', reason_at: notice.indexOf(reason),
            reason_end: notice.length, prompt_at: notice.length, content_length: notice.length,
          },
          uuid: '$id', session_id: '$conversation',
        },
        {
          type: 'result', subtype: 'success', is_error: false, num_turns: 0, stop_reason: null,
          result, prompt_ending: { kind: 'blocked_by_hook' }, uuid: '$id', session_id: '$conversation',
        },
      ]);
      expect(await conversation.outcome()).toMatchObject({ status: 'failed', reason: expect.stringContaining(reason) });
      if ('readRun' in conversation) {
        expect(conversation.readRun()?.inputTurns?.last).toMatchObject({ state: 'failed' });
      } else {
        expect(conversation.readAppTranscriptSources().rows
          .filter(row => JSON.stringify(row.content).includes('Original prompt:'))).toHaveLength(0);
      }
      await conversation.send('Try again.');
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2), { timeout: 15_000 });
      await engine.vendor.say('The next answer.');
      await engine.vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    } finally { await conversation.dispose(); }
  }));

  // SDK 0.3.337 SDKStatusMessage.compact_result and compact_error.
  it('reports why automatic compaction failed and completes the answer', () => withClaudeEngine(async engine => {
    const observedCompactions: unknown[] = [];
    const conversation = await start(withRuntimeObserver(engine, event => {
      if (event.kind === 'context-compaction') observedCompactions.push(event);
    }), 'First message');
    const reason = 'Conversation too long to compact';
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      await engine.vendor.replay!([
        { type: 'system', subtype: 'status', status: 'compacting', uuid: '$id', session_id: '$conversation' },
        { type: 'system', subtype: 'status', status: null, compact_result: 'failed',
          compact_error: reason, uuid: '$id', session_id: '$conversation' },
      ]);
      await engine.vendor.say('Going on');
      await engine.vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
      await vi.waitFor(() => expect(conversation.shown()).toContain('Going on'), { timeout: 15_000 });
      expect(observedCompactions).toContainEqual(expect.objectContaining({
        phase: 'failed', trigger: 'automatic', diagnostic: expect.objectContaining({ message: reason }),
      }));
      if (surface === 'Session') await vi.waitFor(() => expect(conversation.readAppTranscriptSources().rows).toContainEqual(
        expect.objectContaining({ role: 'event', content: { type: 'message', message: reason } }),
      ));
    } finally { await conversation.dispose(); }
  }));

  // Recorded Claude Code 2.1.358 stream-json for /compact in an empty conversation.
  it('shows why manual compaction failed', () => withClaudeEngine(async engine => {
    const conversation = await start(engine, 'First message');
    const reason = 'Error: No messages to compact';
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      await engine.vendor.say('Hello');
      await engine.vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
      await conversation.send('/compact');
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2), { timeout: 15_000 });
      await engine.vendor.replay!([
        {
          type: 'assistant', uuid: '$id', session_id: '$conversation', parent_tool_use_id: null,
          local_command_source: `<local-command-stderr>${reason}</local-command-stderr>`,
          message: { id: '$id', type: 'message', role: 'assistant', model: '<synthetic>', stop_reason: 'end_turn',
            content: [{ type: 'text', text: reason }] },
        },
        {
          type: 'result', uuid: '$id', session_id: '$conversation', subtype: 'success', is_error: false,
          duration_api_ms: 0, num_turns: 0, stop_reason: null, result: reason,
        },
      ]);
      if (surface === 'Session') await vi.waitFor(() => expect(conversation.readAppTranscriptSources().rows).toContainEqual(
        expect.objectContaining({ role: 'event', content: { type: 'message', message: reason } }),
      ));
      else await vi.waitFor(() => expect(conversation.shown()).toContain(reason), { timeout: 15_000 });
    } finally { await conversation.dispose(); }
  }));
});
